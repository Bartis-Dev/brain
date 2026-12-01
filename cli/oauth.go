package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type session struct {
	URL      string    `json:"url"`
	ClientID string    `json:"client_id"`
	Access   string    `json:"access_token"`
	Refresh  string    `json:"refresh_token"`
	Expires  time.Time `json:"expires"`
}

// A redirect would carry the token to wherever the answer points.
var client = &http.Client{
	Timeout:       30 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func sessionFile(u string) string {
	name := strings.NewReplacer("://", "_", ":", "_", "/", "_").Replace(u)
	return filepath.Join(home(), "sessions", name+".json")
}

func loggedIn() []string {
	files, _ := filepath.Glob(filepath.Join(home(), "sessions", "*.json"))
	var res []string
	for _, f := range files {
		if s, err := readSession(f); err == nil {
			res = append(res, s.URL)
		}
	}
	return res
}

func readSession(file string) (session, error) {
	var s session
	b, err := os.ReadFile(file)
	if err != nil {
		return s, err
	}
	return s, json.Unmarshal(b, &s)
}

func (s session) save() error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return writePrivate(sessionFile(s.URL), b)
}

func random() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func (s *session) token(form url.Values) error {
	form.Set("client_id", s.ClientID)
	form.Set("resource", s.URL+"/mcp")
	r, err := client.PostForm(s.URL+"/oauth/token", form)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode == http.StatusBadRequest || r.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("the sign-in is no longer valid; run: brain login %s", s.URL)
	}
	var t struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Expires int    `json:"expires_in"`
	}
	if r.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&t) != nil || t.Access == "" {
		return fmt.Errorf("%s answered %s to the sign-in", s.URL, r.Status)
	}
	s.Access, s.Expires = t.Access, time.Now().Add(time.Duration(t.Expires)*time.Second)
	if t.Refresh != "" {
		s.Refresh = t.Refresh
	}
	return s.save()
}

func login(args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("usage: brain login <https://brain.example.com>")
	}
	u, err := brainURL(args[0])
	if err != nil {
		return err
	}
	r, err := client.Get(u + "/cli/config")
	if err != nil {
		return err
	}
	defer r.Body.Close()
	var cfg struct {
		ClientID string `json:"client_id"`
		Brain    string `json:"brain"`
	}
	if r.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&cfg) != nil || cfg.ClientID == "" {
		return fmt.Errorf("%s does not look like a brain (%s)", u, r.Status)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	redirect := fmt.Sprintf("http://%s/callback", l.Addr())
	verifier, state := random(), random()
	sum := sha256.Sum256([]byte(verifier))
	link := u + "/authorize?" + url.Values{
		"response_type": {"code"}, "client_id": {cfg.ClientID}, "redirect_uri": {redirect}, "state": {state}, "scope": {"secrets"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"}, "resource": {u + "/mcp"},
	}.Encode()

	type answer struct{ code, err string }
	got := make(chan answer, 1)
	srv := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		q := req.URL.Query()
		// Only the answer to this sign-in counts; anything else on this port is ignored.
		if req.URL.Path != "/callback" || q.Get("state") != state {
			http.NotFound(w, req)
			return
		}
		a := answer{q.Get("code"), q.Get("error")}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		msg := "Signed in. You can close this page."
		if a.code == "" {
			msg = "Not signed in: " + html.EscapeString(a.err)
		}
		fmt.Fprintf(w, "<!doctype html><title>brain</title><p>%s</p>", msg)
		select {
		case got <- a:
		default:
		}
	})}
	go srv.Serve(l)
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		srv.Shutdown(ctx)
	}()
	fmt.Printf("Sign in to %s in your browser:\n%s\n", cfg.Brain, link)
	if os.Getenv("BRAIN_NO_BROWSER") == "" {
		openBrowser(link)
	}
	select {
	case a := <-got:
		if a.code == "" {
			return fmt.Errorf("not signed in: %s", a.err)
		}
		s := session{URL: u, ClientID: cfg.ClientID}
		if err := s.token(url.Values{"grant_type": {"authorization_code"}, "code": {a.code}, "redirect_uri": {redirect}, "code_verifier": {verifier}}); err != nil {
			return err
		}
		return showMe(u)
	case <-time.After(10 * time.Minute):
		return fmt.Errorf("nobody signed in within 10 minutes")
	}
}

func openBrowser(u string) {
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start()
	case "darwin":
		exec.Command("open", u).Start()
	default:
		exec.Command("xdg-open", u).Start()
	}
}

func logout(args []string) error {
	c, err := loadConfig()
	if err != nil {
		return err
	}
	u, err := pick(c, strings.Join(args, ""))
	if err != nil {
		return err
	}
	if s, err := readSession(sessionFile(u)); err == nil {
		// Best effort: the local file goes either way.
		if r, err := client.PostForm(u+"/oauth/token", url.Values{"token": {s.Refresh}, "client_id": {s.ClientID}}); err == nil {
			r.Body.Close()
		}
	}
	return os.Remove(sessionFile(u))
}

type me struct {
	Brain    string   `json:"brain"`
	Owner    string   `json:"owner"`
	Name     string   `json:"name"`
	Role     string   `json:"role"`
	Projects []string `json:"projects"`
	Secrets  bool     `json:"secrets"`
}

func showMe(u string) error {
	var m me
	if err := api(u, "GET", "/me", nil, &m); err != nil {
		return err
	}
	fmt.Printf("%s: %s of %s, signed in as %s (%s)\n", u, m.Brain, m.Owner, m.Name, m.Role)
	return nil
}

func status() error {
	c, err := loadConfig()
	if err != nil {
		return err
	}
	for _, u := range loggedIn() {
		if err := showMe(u); err != nil {
			fmt.Println(u+":", err)
		}
	}
	if c.Own != "" {
		fmt.Println("own brain:", c.Own)
	}
	return nil
}

// api calls the brain with this device's sign-in. Answers are never printed here.
func api(u, method, path string, in, out any) error {
	s, err := readSession(sessionFile(u))
	if err != nil {
		return fmt.Errorf("not signed in to %s; run: brain login %s", u, u)
	}
	if time.Until(s.Expires) < time.Minute {
		if err := s.token(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {s.Refresh}}); err != nil {
			return err
		}
	}
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, s.URL+"/mcp/cli"+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.Access)
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	r, err := client.Do(req)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil {
		return err
	}
	if r.StatusCode != http.StatusOK {
		var e struct{ Error string }
		if json.Unmarshal(b, &e) == nil && e.Error != "" {
			return fmt.Errorf("%s", e.Error)
		}
		if r.StatusCode == http.StatusUnauthorized || r.StatusCode == http.StatusForbidden {
			return fmt.Errorf("no access to %s (any more); run: brain login %s", u, u)
		}
		return fmt.Errorf("%s answered %s", u, r.Status)
	}
	return json.Unmarshal(b, out)
}
