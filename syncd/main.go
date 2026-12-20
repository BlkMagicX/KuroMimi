// KuroMimi read-only sync endpoint. SSH remains the control plane.
package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"flag"
	"fmt"
	"github.com/hiddeco/sshsig"
	"golang.org/x/crypto/ssh"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Access struct {
	Order          []string               `json:"memberOrder,omitempty"`
	ID             string                 "json:\"id\""
	Workspace      string                 "json:\"workspace\""
	Root           string                 "json:\"root\""
	Admin          string                 "json:\"admin\""
	AccessRevision string                 "json:\"accessRevision\""
	Members        map[string]member      "json:\"members\""
	Invitations    map[string]*invitation "json:\"invitations,omitempty\""
}

var validID = regexp.MustCompile("^[\\p{L}\\p{N}_-]+$")

func access(id string) (a Access, ok bool) {
	if !validID.MatchString(id) {
		return
	}
	b, e := os.ReadFile(filepath.Join("access", id+".json"))
	if e != nil || json.Unmarshal(b, &a) != nil || a.ID != id || a.Admin == "" || !filepath.IsAbs(a.Root) {
		return
	}
	a.assign() // Legacy members get stable slots before any grant changes.
	return a, true
}
func (a Access) allows(k string) bool {
	if k == "" {
		return false
	}
	role := a.Members[k].Role
	return k == a.Admin || role == "full" || role == "experiment" || role == "read"
}

type ticket struct {
	ID, Key, Revision string
	Until             time.Time
}

var sessions = map[string]ticket{}
var mu sync.Mutex

func random() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}
func issue(id, key, revision string, life time.Duration) string {
	mu.Lock()
	defer mu.Unlock()
	for k, t := range sessions {
		if time.Now().After(t.Until) {
			delete(sessions, k)
		}
	}
	if len(sessions) >= 4096 {
		return ""
	}
	v := random()
	sessions[v] = ticket{id, key, revision, time.Now().Add(life)}
	return v
}
func lookup(a Access, token string, nonce bool) bool {
	mu.Lock()
	defer mu.Unlock()
	t, ok := sessions[token]
	if !ok || t.ID != a.ID || t.Revision != a.AccessRevision || time.Now().After(t.Until) {
		return false
	}
	if nonce && t.Key == "" {
		delete(sessions, token)
		return true
	}
	return !nonce && a.allows(t.Key)
}
func login(w http.ResponseWriter, r *http.Request) {
	a, ok := access(r.PathValue("id"))
	var req struct{ Nonce, Device, Signature string }
	if ok && json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) == nil && a.allows(req.Device) && lookup(a, req.Nonce, true) {
		key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(req.Device))
		sig, e := sshsig.Unarmor([]byte(req.Signature))
		if err == nil && e == nil && key.Type() == "ssh-ed25519" && sshsig.Verify(strings.NewReader(fmt.Sprintf("%q", req.Nonce)), sig, key, sig.HashAlgorithm, "kuromimi-sync") == nil {
			if token := issue(a.ID, req.Device, a.AccessRevision, 15*time.Minute); token != "" {
				json.NewEncoder(w).Encode(token)
				return
			}
		}
	}
	w.WriteHeader(403)
}

// Keep file I/O bounded even when many clients reconnect together. Event
// streams and index reads never occupy transfer slots.
var transfers = make(chan struct{}, 12)

func read(w http.ResponseWriter, r *http.Request) {
	a, ok := access(r.PathValue("id"))
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || !lookup(a, token, false) {
		w.WriteHeader(401)
		return
	}
	idx, err := getIndex(a)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	op := r.PathValue("op")
	if op == "file" || op == "batch" || op == "document" {
		select {
		case transfers <- struct{}{}:
			defer func() { <-transfers }()
		case <-r.Context().Done():
			return
		}
		current, valid := access(a.ID)
		if !valid || !lookup(current, token, false) {
			w.WriteHeader(401)
			return
		}
	}
	switch op {
	case "batch":
		idx.batch(w, r)
	case "summary":
		idx.summary(w, a, token)
	case "index":
		idx.list(w, r)
	case "document":
		idx.document(w, r)
	case "file":
		idx.file(w, r)
	case "events":
		idx.events(w, r, func() bool { now, ok := access(a.ID); return ok && lookup(now, token, false) })
	default:
		w.WriteHeader(404)
	}
}
func cert(ip net.IP) {
	if _, e := os.Stat("cert.pem"); os.IsNotExist(e) {
		key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		must(e)
		tmpl := &x509.Certificate{Subject: pkix.Name{CommonName: "KuroMimi Sync"}, BasicConstraintsValid: true, SerialNumber: new(big.Int).SetBytes([]byte(random()[:16])), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(2, 0, 0), IPAddresses: []net.IP{ip}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
		// A single-use issuer lets older system TLS libraries validate the chain.
		// The signing key is never persisted.
		signer, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		must(e)
		ca := &x509.Certificate{Subject: pkix.Name{CommonName: "KuroMimi Sync Local CA"}, SerialNumber: new(big.Int).SetBytes([]byte(random()[:16])), NotBefore: tmpl.NotBefore, NotAfter: tmpl.NotAfter, BasicConstraintsValid: true, IsCA: true, KeyUsage: x509.KeyUsageCertSign, MaxPathLenZero: true}
		issuer, e := x509.CreateCertificate(rand.Reader, ca, ca, &signer.PublicKey, signer)
		must(e)
		ca, e = x509.ParseCertificate(issuer)
		must(e)
		raw, e := x509.CreateCertificate(rand.Reader, tmpl, ca, &key.PublicKey, signer)
		must(e)
		priv, e := x509.MarshalECPrivateKey(key)
		must(e)
		for _, p := range []struct {
			name, kind string
			b          []byte
		}{{"key.pem", "EC PRIVATE KEY", priv}, {"ca.pem", "CERTIFICATE", issuer}, {"cert.pem", "CERTIFICATE", raw}} {
			f, e := os.OpenFile(p.name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			must(e)
			must(pem.Encode(f, &pem.Block{Type: p.kind, Bytes: p.b}))
			must(f.Close())
		}
	}
}
func must(e error) {
	if e != nil {
		log.Fatal(e)
	}
}
func main() {
	addr := flag.String("listen", "", "Private IP:port")
	dir := flag.String("data", ".", "Protected service directory")
	flag.Parse()
	must(os.Chdir(*dir))
	host, _, e := net.SplitHostPort(*addr)
	must(e)
	ip := net.ParseIP(host)
	if ip == nil || !(ip.IsPrivate() || ip.IsLoopback()) {
		log.Fatal("Private IP required")
	}
	cert(ip)
	go seedActivity()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/{id}/activity", activityHandler)
	mux.HandleFunc("POST /v1/{id}/activity", activityHandler)
	mux.HandleFunc("GET /v1/issuer", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "ca.pem") })
	mux.HandleFunc("POST /v1/{id}/invite", inviteHandler)
	mux.HandleFunc("GET /v1/{id}/challenge", func(w http.ResponseWriter, r *http.Request) {
		a, ok := access(r.PathValue("id"))
		if ok {
			if nonce := issue(a.ID, "", a.AccessRevision, 30*time.Second); nonce != "" {
				json.NewEncoder(w).Encode(nonce)
				return
			}
		}
		w.WriteHeader(403)
	})
	mux.HandleFunc("POST /v1/{id}/login", login)
	mux.HandleFunc("GET /v1/{id}/{op}", read)
	mux.HandleFunc("POST /v1/{id}/batch", func(w http.ResponseWriter, r *http.Request) { r.SetPathValue("op", "batch"); read(w, r) })
	server := &http.Server{Addr: *addr, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		mux.ServeHTTP(w, r)
	}), ReadTimeout: 10 * time.Second, WriteTimeout: 120 * time.Second, IdleTimeout: 75 * time.Second, MaxHeaderBytes: 16384, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12}}
	must(server.ListenAndServeTLS("cert.pem", "key.pem"))
}
