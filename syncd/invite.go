package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/hiddeco/sshsig"
	"golang.org/x/crypto/ssh"
)

type member struct {
	Role  string "json:\"role\""
	Label string "json:\"label\""
}
type application struct {
	Device string
	State  string
}
type invitation struct {
	ID, Digest, Role string
	Expires          int64
	Issued           int64
	Applications     map[string]application
	Profile          json.RawMessage
}
type command struct {
	Nonce, Action, Workspace, Invite, Request, Secret, Role string
	Hours, Limit                                            int
	Approved                                                bool
	Profile                                                 json.RawMessage
}
type result map[string]any

var denied = errors.New("not authorized")
var conflict = errors.New("invalid or expired")
var ranks = map[string]int{"full": 3, "experiment": 2, "read": 1}

func digest(secret string) string {
	h := sha256.Sum256([]byte(secret))
	return base64.RawURLEncoding.EncodeToString(h[:])
}

const invitationLifetime = 24 * 60 * 60

// Legacy invitations do not carry an issue time. Do not honor their policies.
func (i *invitation) valid(now int64) bool {
	return i != nil && i.Issued > 0 && i.Expires == i.Issued+invitationLifetime && now < i.Expires && len(i.Applications) <= 1
}
func validProof(a Access, r *http.Request) (string, command, error) {
	var proof struct{ Device, Body, Signature string }
	var cmd command
	if json.NewDecoder(r.Body).Decode(&proof) != nil {
		return "", cmd, denied
	}
	raw, err := base64.StdEncoding.DecodeString(proof.Body)
	if err != nil || json.Unmarshal(raw, &cmd) != nil || !lookup(a, cmd.Nonce, true) {
		return "", cmd, denied
	}
	key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(proof.Device))
	if err != nil || key.Type() != "ssh-ed25519" || strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key))) != proof.Device {
		return "", cmd, denied
	}
	sig, err := sshsig.Unarmor([]byte(proof.Signature))
	if err != nil || sshsig.Verify(strings.NewReader(fmt.Sprintf("%q", proof.Body)), sig, key, sig.HashAlgorithm, "kuromimi-invite") != nil {
		return "", cmd, denied
	}
	return proof.Device, cmd, nil
}

// The directory mutex is shared with WSL membership updates. A single atomic
// replace commits the application state and its grant together.
func mutate(id string, fn func(*Access) (result, bool, error)) (result, error) {
	lock := filepath.Join("access", "."+id+".lock")
	if err := os.Mkdir(lock, 0700); err != nil {
		return nil, conflict
	}
	defer os.Remove(lock)
	a, ok := access(id)
	if !ok {
		return nil, denied
	}
	out, dirty, err := fn(&a)
	if err != nil || !dirty {
		return out, err
	}
	file, err := os.CreateTemp("access", ".pending-")
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(a)
	if err == nil {
		err = file.Sync()
	}
	if e := file.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(file.Name(), filepath.Join("access", id+".json"))
	}
	return out, err
}
func (a *Access) role(key string) string {
	if a.Admin == key {
		return "full"
	}
	return a.Members[key].Role
}
func (a *Access) grant(device, role string) {
	if a.Members == nil {
		a.Members = map[string]member{}
	}
	a.Members[device] = member{Role: role}
	a.assign()
	a.AccessRevision = random()
}
func (a *Access) manage(key string, c command, now int64) (result, bool, error) {
	if c.Action == "preview" || c.Action == "apply" || c.Action == "status" {
		var inv *invitation
		for _, item := range a.Invitations {
			if item.Digest == digest(c.Secret) {
				inv = item
				break
			}
		}
		if !inv.valid(now) {
			return nil, false, conflict
		}
		base := result{"id": a.ID, "workspace": a.Workspace, "role": inv.Role, "expires": inv.Expires}
		if a.allows(key) {
			base["state"] = "accepted"
			base["role"] = a.role(key)
			if c.Action != "preview" {
				base["profile"] = inv.Profile
			}
			return base, false, nil
		}
		for _, v := range inv.Applications {
			if v.Device == key {
				if v.State == "accepted" {
					return nil, false, denied
				}
				base["state"] = v.State
				return base, false, nil
			}
		}
		if len(inv.Applications) != 0 {
			return nil, false, conflict
		}
		if c.Action == "preview" {
			base["state"] = "available"
			return base, false, nil
		}
		if c.Action != "apply" {
			return nil, false, conflict
		}
		request := application{key, "pending"}
		inv.Applications[random()] = request
		base["state"] = request.State
		return base, true, nil
	}
	if key != a.Admin || c.Workspace != a.Workspace {
		return nil, false, denied
	}
	if a.Invitations == nil {
		a.Invitations = map[string]*invitation{}
	}
	switch c.Action {
	case "create":
		for k, it := range a.Invitations {
			if !it.valid(now) {
				delete(a.Invitations, k)
			}
		}
		if ranks[c.Role] < 1 || (c.Limit != 0 && c.Limit != 1) || (c.Hours != 0 && c.Hours != 24) || len(a.Invitations) >= 128 ||
			len(c.Profile) == 0 || len(c.Profile) > 2048 {
			return nil, false, conflict
		}
		// Reject older clients asking for a grant without administrator review.
		if c.Approved {
			return nil, false, denied
		}
		var b [16]byte
		rand.Read(b[:])
		secret := base64.RawURLEncoding.EncodeToString(b[:])
		inv := &invitation{ID: random(), Digest: digest(secret), Role: c.Role, Issued: now, Expires: now + invitationLifetime, Applications: map[string]application{}, Profile: c.Profile}
		a.Invitations[inv.ID] = inv
		return result{"secret": secret, "expires": inv.Expires, "invite": inv.ID}, true, nil
	case "list":
		list := []result{}
		requests := []result{}
		for _, i := range a.Invitations {
			if !i.valid(now) {
				continue
			}
			remaining := 1 - len(i.Applications)
			pending := 0
			for k, v := range i.Applications {
				if v.State != "pending" || a.allows(v.Device) {
					continue
				}
				pending++
				requests = append(requests, result{"invite": i.ID, "request": k, "device": v.Device, "role": i.Role, "expires": i.Expires})
			}
			if remaining > 0 || pending > 0 {
				list = append(list, result{"invite": i.ID, "remaining": remaining, "role": i.Role, "expires": i.Expires})
			}
		}
		return result{"invites": list, "requests": requests}, false, nil
	case "withdraw", "accept", "reject":
		i := a.Invitations[c.Invite]
		if !i.valid(now) {
			return nil, false, conflict
		}
		if c.Action == "withdraw" {
			delete(a.Invitations, c.Invite)
			return result{"ok": true}, true, nil
		}
		v, ok := i.Applications[c.Request]
		if !ok || v.State != "pending" || a.allows(v.Device) {
			return nil, false, conflict
		}
		if c.Action == "accept" {
			if ranks[c.Role] == 0 || ranks[c.Role] > ranks[i.Role] {
				return nil, false, denied
			}
			a.grant(v.Device, c.Role)
			v.State = "accepted"
		} else {
			v.State = "rejected"
		}
		i.Applications[c.Request] = v
		return result{"ok": true}, true, nil
	}
	return nil, false, conflict
}
func inviteHandler(w http.ResponseWriter, r *http.Request) {
	a, ok := access(r.PathValue("id"))
	if !ok {
		w.WriteHeader(403)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	device, c, err := validProof(a, r)
	if err != nil {
		w.WriteHeader(403)
		return
	}
	var out result
	if c.Action == "list" || c.Action == "status" || c.Action == "preview" {
		out, _, err = a.manage(device, c, time.Now().Unix())
	} else {
		out, err = mutate(a.ID, func(current *Access) (result, bool, error) {
			if current.AccessRevision != a.AccessRevision || a.Admin != current.Admin {
				return nil, false, conflict
			}
			return current.manage(device, c, time.Now().Unix())
		})
	}
	if err == denied {
		w.WriteHeader(403)
		return
	}
	if err != nil {
		w.WriteHeader(409)
		return
	}
	json.NewEncoder(w).Encode(out)
}
