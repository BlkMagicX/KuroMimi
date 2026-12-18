package main

import (
	"encoding/json"
	"testing"
	"time"
)

func TestInviteLife(t *testing.T) {
	a := Access{ID: "example", Admin: "owner", Workspace: "/sample", AccessRevision: "start"}
	makeInvite := command{Action: "create", Workspace: a.Workspace, Role: "experiment", Profile: json.RawMessage("{}")}
	if _, _, e := a.manage("guest", makeInvite, 1); e == nil {
		t.Fatal("non-owner")
	}
	makeInvite.Approved = true
	if _, _, e := a.manage("owner", makeInvite, 1); e == nil {
		t.Fatal("automatic editor")
	}
	makeInvite.Approved = false
	out, _, err := a.manage("owner", makeInvite, 1)
	if err != nil {
		t.Fatal(err)
	}
	id := out["invite"].(string)
	apply := command{Action: "apply", Secret: out["secret"].(string)}
	if _, _, e := a.manage("guest", apply, 86401); e == nil {
		t.Fatal("expired")
	}
	first, dirty, e := a.manage("guest", apply, 1)
	if e != nil || !dirty || first["state"] != "pending" || a.allows("guest") {
		t.Fatal("pending")
	}
	if _, dirty, e := a.manage("guest", apply, 2); e != nil || dirty {
		t.Fatal("retry")
	}
	if _, _, e := a.manage("extra", apply, 3); e == nil {
		t.Fatal("limit")
	}
	accept := command{Action: "accept", Workspace: a.Workspace, Invite: id, Role: "full"}
	for key := range a.Invitations[id].Applications {
		accept.Request = key
	}
	if _, _, e := a.manage("owner", accept, 4); e == nil {
		t.Fatal("escalation")
	}
	accept.Role = "read"
	if _, _, e := a.manage("owner", accept, 5); e != nil || a.role("guest") != "read" {
		t.Fatal("grant")
	}
	if _, _, e := a.manage("owner", accept, 6); e == nil {
		t.Fatal("replay")
	}
	delete(a.Members, "guest")
	if _, _, e := a.manage("guest", apply, 7); e == nil {
		t.Fatal("regrant")
	}
	if out["expires"] != int64(86401) {
		t.Fatal("lifetime")
	}
	makeInvite.Role = "read"
	for _, bad := range []command{
		{Approved: true}, {Hours: 25}, {Hours: 1}, {Limit: 2},
	} {
		bad.Action, bad.Workspace, bad.Role, bad.Profile = "create", a.Workspace, "read", makeInvite.Profile
		if _, _, e := a.manage("owner", bad, 8); e == nil {
			t.Fatal("override allowed")
		}
	}
	out, _, _ = a.manage("owner", makeInvite, 8)
	apply.Secret = out["secret"].(string)
	if r, _, e := a.manage("other", apply, 9); e != nil || r["state"] != "pending" || a.allows("other") {
		t.Fatal("reader skipped review")
	}
	a.Invitations[out["invite"].(string)].Issued = 0
	if _, _, e := a.manage("other", apply, 10); e == nil {
		t.Fatal("legacy invitation accepted")
	}
	nonce := issue(a.ID, "", a.AccessRevision, time.Minute)
	if !lookup(a, nonce, true) || lookup(a, nonce, true) {
		t.Fatal("nonce reuse")
	}
}
