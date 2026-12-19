use crate::mcp::{
    connect_and_list_tools, detect_provider_hint, extract_header, http_get_raw_ex,
    http_post_for_server_ex, http_post_form_raw_ex, load_mcp_servers, now_ms,
    parse_mcp_servers_json, title_case, upsert_mcp_server, url_origin, validate_http_url,
    McpConnectResult, McpOAuthState, McpServerConfig,
};
use crate::recovery::sha256_bytes;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthMetadata {
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub registration_endpoint: Option<String>,
    pub scopes: Option<String>,
    pub resource: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpOAuthSession {
    pub session_id: String,
    pub server_id: String,
    pub server_name: String,
    /// "discovering" | "waiting_for_browser" | "exchanging" | "completed" | "failed" | "canceled"
    pub state: String,
    pub authorize_url: Option<String>,
    pub status_message: String,
    pub error: Option<String>,
    pub connect_result: Option<McpConnectResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLocalMcp {
    pub source_app: String,
    pub config_path: String,
    pub server_id: String,
    pub name: String,
    pub provider_hint: String,
    pub transport: String,
    pub endpoint_preview: String,
    pub already_configured: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMcpImportPick {
    pub config_path: String,
    pub server_id: String,
}

pub struct McpOAuthManager {
    session: Arc<Mutex<Option<McpOAuthSession>>>,
    cancel_flag: Arc<Mutex<Option<Arc<AtomicBool>>>>,
}

impl McpOAuthManager {
    pub fn new() -> Self {
        Self {
            session: Arc::new(Mutex::new(None)),
            cancel_flag: Arc::new(Mutex::new(None)),
        }
    }

    pub fn current_session(&self) -> Option<McpOAuthSession> {
        self.session.lock().ok().and_then(|g| g.clone())
    }

    pub fn cancel(&self) {
        if let Ok(mut g) = self.cancel_flag.lock() {
            if let Some(flag) = g.take() {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if let Ok(mut g) = self.session.lock() {
            if let Some(sess) = g.as_mut() {
                if sess.state == "discovering" || sess.state == "waiting_for_browser" {
                    sess.state = "canceled".to_string();
                    sess.status_message = "Sign-in canceled.".to_string();
                }
            }
        }
    }

    /// Starts a non-blocking MCP OAuth 2.1 + PKCE browser sign-in flow for `server`.
    /// When `open_browser` is true, automatically launches the user's default browser.
    pub fn start_sign_in(
        &self,
        config_dir: PathBuf,
        server: McpServerConfig,
        open_browser: bool,
    ) -> Result<McpOAuthSession, String> {
        if server.transport == "stdio" || server.url.trim().is_empty() {
            return Err("Browser OAuth sign-in is only available for remote HTTP/SSE MCP servers."
                .to_string());
        }

        // Cancel any previous in-flight OAuth wait cleanly
        self.cancel();

        let session_id = format!("oauth-{}-{}", now_ms(), std::process::id());
        let initial = McpOAuthSession {
            session_id: session_id.clone(),
            server_id: server.id.clone(),
            server_name: server.name.clone(),
            state: "discovering".to_string(),
            authorize_url: None,
            status_message: format!("Discovering sign-in endpoint for {}…", server.name),
            error: None,
            connect_result: None,
        };

        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut g) = self.cancel_flag.lock() {
            *g = Some(Arc::clone(&cancel));
        }
        if let Ok(mut g) = self.session.lock() {
            *g = Some(initial.clone());
        }

        let sess_arc = Arc::clone(&self.session);
        let sid_owned = session_id.clone();

        thread::spawn(move || {
            let outcome = run_oauth_browser_flow(
                &config_dir,
                server,
                open_browser,
                &cancel,
                |state, auth_url, msg| {
                    if let Ok(mut g) = sess_arc.lock() {
                        if let Some(cur) = g.as_mut() {
                            if cur.session_id == sid_owned {
                                cur.state = state.to_string();
                                if let Some(u) = auth_url {
                                    cur.authorize_url = Some(u);
                                }
                                cur.status_message = msg;
                            }
                        }
                    }
                },
            );

            if let Ok(mut g) = sess_arc.lock() {
                if let Some(cur) = g.as_mut() {
                    if cur.session_id == sid_owned {
                        match outcome {
                            Ok(conn) => {
                                cur.state = "completed".to_string();
                                cur.status_message = if conn.ok {
                                    format!(
                                        "Signed in to {} — {} tool{} ready.",
                                        cur.server_name,
                                        conn.tools.len(),
                                        if conn.tools.len() == 1 { "" } else { "s" }
                                    )
                                } else {
                                    conn.error
                                        .clone()
                                        .unwrap_or_else(|| "Signed in, but tool discovery failed.".to_string())
                                };
                                cur.error = if conn.ok { None } else { conn.error.clone() };
                                cur.connect_result = Some(conn);
                            }
                            Err(err) => {
                                if cancel.load(Ordering::SeqCst) {
                                    cur.state = "canceled".to_string();
                                    cur.status_message = "Sign-in canceled.".to_string();
                                } else {
                                    cur.state = "failed".to_string();
                                    cur.status_message = err.clone();
                                    cur.error = Some(err);
                                }
                            }
                        }
                    }
                }
            }
        });

        Ok(initial)
    }
}

// Keep the original MCP authority across every discovery and token request.
#[cfg(test)]
fn validate_oauth_url(url: &str, server: &str) -> Result<(), String> {
    validate_oauth_url_ex(url, server, false)
}

fn validate_oauth_url_ex(url: &str, server: &str, allow_private_network: bool) -> Result<(), String> {
    // The shared agent resolves and checks DNS when it opens each connection.
    crate::mcp::validate_outbound_fetch_url_ex(url, Some(server), allow_private_network).map(|_| ())
}

fn same_http_origin(url: &str, server: &str) -> bool {
    matches!((tauri::Url::parse(url), tauri::Url::parse(server)),
        (Ok(a), Ok(b)) if a.origin() == b.origin())
}

/// Discovers OAuth 2.1 authorization server metadata via RFC 9728 + RFC 8414 + OIDC fallback.
#[allow(dead_code)]
pub fn discover_oauth_metadata(
    server_url: &str,
    www_authenticate: Option<&str>,
) -> Result<OAuthMetadata, String> {
    discover_oauth_metadata_ex(server_url, www_authenticate, false)
}

pub fn discover_oauth_metadata_ex(
    server_url: &str,
    www_authenticate: Option<&str>,
    allow_private_network: bool,
) -> Result<OAuthMetadata, String> {
    let url = server_url.trim();
    validate_oauth_url_ex(url, url, allow_private_network)?;
    let origin = url_origin(url)
        .ok_or_else(|| "Invalid MCP server URL for OAuth discovery".to_string())?;
    let empty_hdrs = HashMap::new();

    // 1. Try RFC 9728 Protected Resource Metadata
    let mut prm_candidates: Vec<String> = Vec::new();
    if let Some(wa) = www_authenticate {
        if let Some(rm) = extract_www_auth_param(wa, "resource_metadata") {
            // S4 fix: only accept resource_metadata on the matching server origin
            if validate_oauth_url_ex(&rm, url, allow_private_network).is_ok()
                && same_http_origin(&rm, url)
            {
                prm_candidates.push(rm);
            }
        }
    }
    let path_part = &url[origin.len()..];
    let clean_path = path_part.split('?').next().unwrap_or("").trim_end_matches('/');
    if !clean_path.is_empty() && clean_path != "/" {
        prm_candidates.push(format!("{origin}/.well-known/oauth-protected-resource{clean_path}"));
    }
    prm_candidates.push(format!("{origin}/.well-known/oauth-protected-resource"));

    let mut auth_server_bases: Vec<String> = Vec::new();
    let mut resource_uri: Option<String> = None;
    let mut prm_scopes: Option<String> = None;

    for cand in &prm_candidates {
        validate_oauth_url_ex(cand, url, allow_private_network)?;
        if let Ok((status, _, body)) = http_get_raw_ex(cand, Some(url), &empty_hdrs, 10, allow_private_network) {
            if (200..300).contains(&status) {
                if let Ok(val) = serde_json::from_str::<Value>(&body) {
                    if let Some(res) = val.get("resource").and_then(Value::as_str) {
                        // S4 fix: advertised RFC 9728 `resource` MUST match configured server origin!
                        if validate_oauth_url_ex(res, url, allow_private_network).is_err()
                            || !same_http_origin(res, url)
                        {
                            return Err(format!(
                                "OAuth security error: server advertised mismatched resource '{res}' (expected origin '{origin}')"
                            ));
                        }
                        resource_uri = Some(res.to_string());
                    }
                    if let Some(arr) = val.get("scopes_supported").and_then(Value::as_array) {
                        let s: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                        if !s.is_empty() {
                            prm_scopes = Some(s.join(" "));
                        }
                    }
                    if let Some(arr) = val.get("authorization_servers").and_then(Value::as_array) {
                        for item in arr {
                            if let Some(base) = item.as_str() {
                                let clean_base = base.trim().trim_end_matches('/');
                                // S1/S4 fix: strictly validate every authorization_server URL before querying
                                if validate_oauth_url_ex(clean_base, url, allow_private_network).is_ok() {
                                    auth_server_bases.push(clean_base.to_string());
                                }
                            }
                        }
                    }
                    if !auth_server_bases.is_empty() {
                        break;
                    }
                }
            }
        }
    }

    if auth_server_bases.is_empty() {
        auth_server_bases.push(origin.clone());
    }

    // 2. Try RFC 8414 OAuth Authorization Server Metadata (+ OIDC fallback)
    for base in &auth_server_bases {
        let Some(base_origin) = url_origin(base) else {
            continue;
        };
        let mut as_urls: Vec<String> = Vec::new();
        let base_path = base[base_origin.len()..].trim_end_matches('/');
        if !base_path.is_empty() && base_path != "/" {
            as_urls.push(format!(
                "{base_origin}/.well-known/oauth-authorization-server{base_path}"
            ));
            as_urls.push(format!(
                "{base_origin}/.well-known/openid-configuration{base_path}"
            ));
            as_urls.push(format!("{base}/.well-known/openid-configuration"));
        }
        as_urls.push(format!("{base}/.well-known/oauth-authorization-server"));
        as_urls.push(format!("{base}/.well-known/openid-configuration"));

        for as_url in as_urls {
            validate_oauth_url_ex(&as_url, url, allow_private_network)?;
            if let Ok((status, _, body)) = http_get_raw_ex(&as_url, Some(url), &empty_hdrs, 10, allow_private_network) {
                if (200..300).contains(&status) {
                    if let Ok(val) = serde_json::from_str::<Value>(&body) {
                        // S4 fix: validate RFC 8414 `issuer` matches the queried authorization server!
                        if let Some(issuer) = val.get("issuer").and_then(Value::as_str) {
                            let clean_iss = issuer.trim().trim_end_matches('/');
                            if !clean_iss.eq_ignore_ascii_case(base)
                                && !same_http_origin(clean_iss, base)
                            {
                                continue;
                            }
                        }
                        let auth_ep = val
                            .get("authorization_endpoint")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_string())
                            .filter(|u| crate::mcp::validate_browser_destination_ex(u, url, allow_private_network).is_ok());
                        let tok_ep = val
                            .get("token_endpoint")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_string())
                            .filter(|u| validate_oauth_url_ex(u, url, allow_private_network).is_ok());
                        if let (Some(authorization_endpoint), Some(token_endpoint)) =
                            (auth_ep, tok_ep)
                        {
                            let registration_endpoint = val
                                .get("registration_endpoint")
                                .and_then(Value::as_str)
                                .map(|s| s.trim().to_string())
                                .filter(|u| validate_oauth_url_ex(u, url, allow_private_network).is_ok());
                            let as_scopes = val
                                .get("scopes_supported")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join(" ")
                                })
                                .filter(|s| !s.is_empty());
                            return Ok(OAuthMetadata {
                                authorization_endpoint,
                                token_endpoint,
                                registration_endpoint,
                                scopes: prm_scopes.or(as_scopes),
                                resource: resource_uri.or_else(|| Some(url.to_string())),
                            });
                        }
                    }
                }
            }
        }
    }

    Err("This MCP server does not advertise browser OAuth discovery — use an API key or custom headers instead.".to_string())
}

fn run_oauth_browser_flow<F>(
    config_dir: &Path,
    mut server: McpServerConfig,
    open_browser: bool,
    cancel: &Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<McpConnectResult, String>
where
    F: FnMut(&str, Option<String>, String),
{
    let allow_priv = server.allow_private_network;
    validate_oauth_url_ex(&server.url, &server.url, allow_priv)?;
    // 1. Lightweight probe to harvest any WWW-Authenticate header
    let empty_hdrs = HashMap::new();
    let probe_wa = if server.url.trim_end_matches('/').ends_with("/sse") {
        http_get_raw_ex(&server.url, Some(&server.url), &empty_hdrs, 8, allow_priv)
            .ok()
            .and_then(|(_, h, _)| extract_header(&h, "www-authenticate"))
    } else {
        let init_probe = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "NeuralChroma", "version": env!("CARGO_PKG_VERSION") }
            }
        });
        http_post_for_server_ex(&server.url, Some(&server.url), &empty_hdrs, None, &init_probe.to_string(), 8, allow_priv)
            .ok()
            .and_then(|(_, h, _)| extract_header(&h, "www-authenticate"))
    };

    let meta = discover_oauth_metadata_ex(&server.url, probe_wa.as_deref(), allow_priv)?;

    if cancel.load(Ordering::SeqCst) {
        return Err("Sign-in canceled".to_string());
    }

    // 2. Bind ephemeral loopback callback server
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Cannot bind local OAuth callback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Cannot inspect callback port: {e}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    // 3. Dynamic Client Registration (RFC 7591)
    let mut client_id = server
        .oauth
        .as_ref()
        .and_then(|o| o.client_id.clone())
        .filter(|s| !s.trim().is_empty());
    let mut client_secret = server
        .oauth
        .as_ref()
        .and_then(|o| o.client_secret.clone());

    if let Some(reg_ep) = &meta.registration_endpoint {
        validate_oauth_url_ex(reg_ep, &server.url, allow_priv)?;
        let reg_body = json!({
            "client_name": "NeuralChroma",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none"
        });
        if let Ok((status, _, body)) =
            http_post_for_server_ex(reg_ep, Some(&server.url), &empty_hdrs, None, &reg_body.to_string(), 15, allow_priv)
        {
            if (200..300).contains(&status) {
                if let Ok(val) = serde_json::from_str::<Value>(&body) {
                    if let Some(cid) = val.get("client_id").and_then(Value::as_str) {
                        client_id = Some(cid.to_string());
                    }
                    if let Some(csec) = val.get("client_secret").and_then(Value::as_str) {
                        client_secret = Some(csec.to_string());
                    }
                }
            }
        }
    }

    let final_client_id = client_id.unwrap_or_else(|| "neuralchroma-desktop".to_string());

    // 4. PKCE S256 verifier + challenge + CSRF state
    let verifier = base64url_encode(&random_bytes(32));
    let challenge = base64url_encode(&sha256_bytes(verifier.as_bytes()));
    let state = base64url_encode(&random_bytes(16));

    let sep = if meta.authorization_endpoint.contains('?') {
        "&"
    } else {
        "?"
    };
    let mut auth_url = format!(
        "{}{sep}response_type=code&client_id={}&redirect_uri={}&code_challenge={}&code_challenge_method=S256&state={}",
        meta.authorization_endpoint,
        url_encode(&final_client_id),
        url_encode(&redirect_uri),
        url_encode(&challenge),
        url_encode(&state)
    );
    if let Some(scope) = &meta.scopes {
        if !scope.trim().is_empty() {
            auth_url.push_str("&scope=");
            auth_url.push_str(&url_encode(scope));
        }
    }
    if let Some(res) = &meta.resource {
        if !res.trim().is_empty() {
            auth_url.push_str("&resource=");
            auth_url.push_str(&url_encode(res));
        }
    }

    on_progress(
        "waiting_for_browser",
        Some(auth_url.clone()),
        format!(
            "Approve {} in your browser — NeuralChroma will connect automatically.",
            server.name
        ),
    );

    if open_browser {
        open_external_url(&auth_url)?;
    }

    // 5. Wait for loopback callback (up to 180 seconds, cancelable)
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Cannot configure callback listener: {e}"))?;
    let deadline = Instant::now() + Duration::from_secs(180);

    let auth_code = loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("Sign-in canceled".to_string());
        }
        if Instant::now() >= deadline {
            return Err("Timed out waiting for browser authorization (3 minutes).".to_string());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buf = vec![0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let target = first_line.split_whitespace().nth(1).unwrap_or("/");

                if !target.starts_with("/callback") {
                    let _ = stream.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                    continue;
                }

                let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
                let params = parse_query_string(query);

                if let Some(err_code) = params.get("error") {
                    let desc = params
                        .get("error_description")
                        .cloned()
                        .unwrap_or_else(|| err_code.clone());
                    write_oauth_html_response(&mut stream, false, &server.name, &desc);
                    return Err(format!("Authorization denied: {desc}"));
                }

                let got_state = params.get("state").map(String::as_str).unwrap_or("");
                if got_state != state {
                    write_oauth_html_response(
                        &mut stream,
                        false,
                        &server.name,
                        "Security state mismatch — please try again from NeuralChroma.",
                    );
                    return Err("OAuth state verification failed.".to_string());
                }

                let Some(code) = params.get("code").cloned().filter(|c| !c.is_empty()) else {
                    write_oauth_html_response(
                        &mut stream,
                        false,
                        &server.name,
                        "No authorization code received.",
                    );
                    return Err("OAuth callback missing authorization code.".to_string());
                };

                write_oauth_html_response(
                    &mut stream,
                    true,
                    &server.name,
                    "You can close this tab and return to NeuralChroma.",
                );
                break code;
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(120));
            }
            Err(e) => return Err(format!("Callback accept error: {e}")),
        }
    };

    // 6. Exchange authorization code for Bearer token (+ refresh token)
    on_progress(
        "exchanging",
        None,
        format!("Completing secure sign-in with {}…", server.name),
    );

    let mut form = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={}",
        url_encode(&auth_code),
        url_encode(&redirect_uri),
        url_encode(&final_client_id),
        url_encode(&verifier)
    );
    if let Some(csec) = &client_secret {
        if !csec.is_empty() {
            form.push_str("&client_secret=");
            form.push_str(&url_encode(csec));
        }
    }
    if let Some(res) = &meta.resource {
        if !res.trim().is_empty() {
            form.push_str("&resource=");
            form.push_str(&url_encode(res));
        }
    }

    validate_oauth_url_ex(&meta.token_endpoint, &server.url, allow_priv)?;
    let (status, _, body) = http_post_form_raw_ex(&meta.token_endpoint, Some(&server.url), &empty_hdrs, &form, 20, allow_priv)?;
    if !(200..300).contains(&status) {
        let preview: String = body.chars().take(260).collect();
        return Err(format!("Token exchange failed (HTTP {status}): {preview}"));
    }

    let tok_json: Value = serde_json::from_str(&body)
        .map_err(|e| format!("Invalid token response JSON: {e}"))?;
    let access_token = tok_json
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "OAuth token endpoint returned no access_token".to_string())?
        .to_string();
    let refresh_token = tok_json
        .get("refresh_token")
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let expires_at_ms = tok_json
        .get("expires_in")
        .and_then(Value::as_u64)
        .map(|secs| now_ms().saturating_add(secs.saturating_mul(1000)));
    let scope = tok_json
        .get("scope")
        .and_then(Value::as_str)
        .map(|s| s.to_string())
        .or(meta.scopes);

    server.oauth = Some(McpOAuthState {
        access_token: Some(access_token),
        refresh_token,
        expires_at_ms,
        token_endpoint: Some(meta.token_endpoint),
        client_id: Some(final_client_id),
        client_secret,
        scope,
    });
    server.last_error = None;
    upsert_mcp_server(config_dir, server.clone())?;

    // 7. Immediately discover all tools!
    let conn = connect_and_list_tools(config_dir, server);
    Ok(conn)
}

/// Refreshes an expired (or forced-refresh) OAuth access token transparently.
pub fn maybe_refresh_oauth_token(
    config_dir: &Path,
    server: &mut McpServerConfig,
    force: bool,
) -> bool {
    let Some(oauth) = server.oauth.clone() else {
        return false;
    };
    let (Some(refresh_tok), Some(tok_ep)) = (oauth.refresh_token.clone(), oauth.token_endpoint.clone()) else {
        return false;
    };
    if !force {
        let Some(exp) = oauth.expires_at_ms else {
            return false;
        };
        // Refresh 60s before expiry
        if now_ms().saturating_add(60_000) < exp {
            return false;
        }
    }

    let mut form = format!(
        "grant_type=refresh_token&refresh_token={}",
        url_encode(&refresh_tok)
    );
    if let Some(cid) = &oauth.client_id {
        if !cid.is_empty() {
            form.push_str("&client_id=");
            form.push_str(&url_encode(cid));
        }
    }
    if let Some(csec) = &oauth.client_secret {
        if !csec.is_empty() {
            form.push_str("&client_secret=");
            form.push_str(&url_encode(csec));
        }
    }

    let empty = HashMap::new();
    if validate_oauth_url_ex(&tok_ep, &server.url, server.allow_private_network).is_err() {
        return false;
    }
    let Ok((status, _, body)) = http_post_form_raw_ex(&tok_ep, Some(&server.url), &empty, &form, 15, server.allow_private_network) else {
        return false;
    };
    if !(200..300).contains(&status) {
        return false;
    }
    let Ok(val) = serde_json::from_str::<Value>(&body) else {
        return false;
    };
    let Some(new_access) = val
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    else {
        return false;
    };

    let new_refresh = val
        .get("refresh_token")
        .and_then(Value::as_str)
        .map(|s| s.to_string())
        .or(oauth.refresh_token);
    let new_exp = val
        .get("expires_in")
        .and_then(Value::as_u64)
        .map(|s| now_ms().saturating_add(s.saturating_mul(1000)))
        .or(oauth.expires_at_ms);

    server.oauth = Some(McpOAuthState {
        access_token: Some(new_access.to_string()),
        refresh_token: new_refresh,
        expires_at_ms: new_exp,
        token_endpoint: Some(tok_ep),
        client_id: oauth.client_id,
        client_secret: oauth.client_secret,
        scope: oauth.scope,
    });
    let _ = upsert_mcp_server(config_dir, server.clone());
    true
}

pub fn sign_out_oauth(config_dir: &Path, server_id: &str) -> Result<Vec<McpServerConfig>, String> {
    let mut list = load_mcp_servers(config_dir);
    if let Some(srv) = list.iter_mut().find(|s| s.id == server_id) {
        srv.oauth = None;
        srv.last_error = None;
        return upsert_mcp_server(config_dir, srv.clone());
    }
    Ok(list)
}

fn known_local_mcp_candidates() -> Vec<(&'static str, PathBuf)> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_default();
    if home.is_empty() {
        return Vec::new();
    }
    let home_path = PathBuf::from(&home);
    let mut candidates: Vec<(&'static str, PathBuf)> = vec![
        (
            "Antigravity",
            home_path.join(".gemini/antigravity/mcp_config.json"),
        ),
        ("Cursor", home_path.join(".cursor/mcp.json")),
        (
            "Windsurf",
            home_path.join(".codeium/windsurf/mcp_config.json"),
        ),
        ("Claude Code", home_path.join(".claude.json")),
    ];
    #[cfg(target_os = "macos")]
    {
        candidates.push((
            "Claude Desktop",
            home_path.join("Library/Application Support/Claude/claude_desktop_config.json"),
        ));
        candidates.push((
            "VS Code",
            home_path.join("Library/Application Support/Code/User/mcp.json"),
        ));
    }
    #[cfg(target_os = "windows")]
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.is_empty() {
            let ap = PathBuf::from(appdata);
            candidates.push(("Claude Desktop", ap.join("Claude/claude_desktop_config.json")));
            candidates.push(("VS Code", ap.join("Code/User/mcp.json")));
        }
    }
    #[cfg(target_os = "linux")]
    {
        candidates.push((
            "Claude Desktop",
            home_path.join(".config/Claude/claude_desktop_config.json"),
        ));
        candidates.push(("VS Code", home_path.join(".config/Code/User/mcp.json")));
    }
    candidates
}

fn redact_endpoint_preview(srv: &McpServerConfig) -> String {
    if srv.transport == "stdio" {
        let bin = Path::new(&srv.command)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(srv.command.as_str());
        if srv.args.is_empty() {
            bin.to_string()
        } else {
            format!("{bin} (+{} arg{})", srv.args.len(), if srv.args.len() == 1 { "" } else { "s" })
        }
    } else {
        // Strip query string, fragment, and any embedded userinfo from URL preview
        let no_query = srv.url.split(['?', '#']).next().unwrap_or(&srv.url);
        if let Some(scheme_end) = no_query.find("://") {
            let scheme = &no_query[..scheme_end + 3];
            let rest = &no_query[scheme_end + 3..];
            if let Some(slash) = rest.find('/') {
                let auth = &rest[..slash];
                let path = &rest[slash..];
                let clean_auth = auth.rsplit('@').next().unwrap_or(auth);
                format!("{scheme}{clean_auth}{path}")
            } else {
                let clean_auth = rest.rsplit('@').next().unwrap_or(rest);
                format!("{scheme}{clean_auth}")
            }
        } else {
            no_query.to_string()
        }
    }
}

/// Scans well-known local AI desktop apps for existing MCP configs (invoked explicitly on user action;
/// strips env/headers and redacts CLI args & URL query strings from previews).
pub fn scan_local_mcp_apps(config_dir: &Path) -> Vec<DiscoveredLocalMcp> {
    let candidates = known_local_mcp_candidates();
    scan_local_mcp_paths(config_dir, &candidates)
}

pub(crate) fn scan_local_mcp_paths(
    config_dir: &Path,
    candidates: &[(&str, PathBuf)],
) -> Vec<DiscoveredLocalMcp> {
    let existing = load_mcp_servers(config_dir);
    let mut found = Vec::new();

    for (app_name, path) in candidates {
        let Ok(raw) = fs::read_to_string(path) else {
            continue;
        };
        let Ok(parsed) = parse_mcp_servers_json(&raw) else {
            continue;
        };
        for srv in parsed {
            let already_configured = existing.iter().any(|e| {
                e.id == srv.id
                    || (!srv.url.is_empty()
                        && e.url.trim_end_matches('/') == srv.url.trim_end_matches('/'))
            });
            let preview = redact_endpoint_preview(&srv);
            found.push(DiscoveredLocalMcp {
                source_app: (*app_name).to_string(),
                config_path: path.display().to_string(),
                server_id: srv.id,
                name: srv.name,
                provider_hint: srv.provider_hint,
                transport: srv.transport,
                endpoint_preview: preview,
                already_configured,
            });
        }
    }
    found
}

/// Imports selected servers directly from allowlisted local app config files into NeuralChroma.
pub fn import_local_mcp_servers(
    config_dir: &Path,
    picks: &[LocalMcpImportPick],
) -> Result<Vec<McpServerConfig>, String> {
    let allowed: Vec<PathBuf> = known_local_mcp_candidates()
        .into_iter()
        .filter_map(|(_, p)| fs::canonicalize(p).ok())
        .collect();
    import_local_mcp_servers_allowlisted(config_dir, picks, &allowed)
}

pub(crate) fn import_local_mcp_servers_allowlisted(
    config_dir: &Path,
    picks: &[LocalMcpImportPick],
    allowed_canonical_paths: &[PathBuf],
) -> Result<Vec<McpServerConfig>, String> {
    let mut imported_any = false;
    for pick in picks {
        let canon = fs::canonicalize(&pick.config_path)
            .map_err(|e| format!("Cannot resolve {}: {e}", pick.config_path))?;
        if !allowed_canonical_paths.iter().any(|p| p == &canon) {
            return Err(format!(
                "Refusing to import MCP config from non-allowlisted path: {}",
                pick.config_path
            ));
        }
        let raw = fs::read_to_string(&canon)
            .map_err(|e| format!("Cannot read {}: {e}", canon.display()))?;
        let parsed = parse_mcp_servers_json(&raw)?;
        if let Some(srv) = parsed.into_iter().find(|s| s.id == pick.server_id) {
            upsert_mcp_server(config_dir, srv)?;
            imported_any = true;
        }
    }
    if !imported_any && !picks.is_empty() {
        return Err("Selected MCP server was no longer found in the source config.".to_string());
    }
    Ok(load_mcp_servers(config_dir))
}

/// Universal smart parser: accepts bare `https://...` URL, `claude mcp add ...` CLI snippet,
/// `npx ...`/`uvx ...` command, or full `mcpServers` JSON!
pub fn parse_quick_connect_input(raw: &str) -> Result<Vec<McpServerConfig>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Paste an MCP URL, a command, or mcpServers JSON.".to_string());
    }

    // 1. JSON snippet
    if trimmed.starts_with('{') {
        return parse_mcp_servers_json(trimmed);
    }

    // 2. `claude mcp add ...` one-liner (commonly copied from provider docs!)
    if trimmed.starts_with("claude mcp add") {
        let tokens: Vec<&str> = trimmed.split_whitespace().collect();
        if let Some(url) = tokens
            .iter()
            .find(|t| t.starts_with("https://") || t.starts_with("http://"))
        {
            let clean_url = url.trim_matches(|c| c == '"' || c == '\'');
            let mut explicit_name: Option<String> = None;
            let mut i = 3;
            while i < tokens.len() {
                let tok = tokens[i];
                if tok == "--transport" || tok == "-t" || tok == "--scope" || tok == "-s" {
                    i += 2;
                    continue;
                }
                if tok.starts_with('-') || tok == *url {
                    i += 1;
                    continue;
                }
                explicit_name = Some(tok.trim_matches(|c| c == '"' || c == '\'').to_string());
                break;
            }
            return Ok(vec![build_url_server(clean_url, explicit_name.as_deref())]);
        }
    }

    // 3. Bare URL (`https://mcp.magnific.com`, `https://mcp.hedra.com`, etc.)
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let first_url = trimmed.split_whitespace().next().unwrap_or(trimmed);
        return Ok(vec![build_url_server(first_url, None)]);
    }

    // 4. Local stdio command (`npx -y some-mcp`, `uvx ...`, `python3 ...`)
    let parts: Vec<String> = trimmed
        .split_whitespace()
        .map(|s| s.trim_matches(|c| c == '"' || c == '\'').to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return Err("Could not parse MCP input.".to_string());
    }

    // Unwrap `npx -y mcp-remote https://...`
    if (parts[0] == "npx" || parts[0].ends_with("/npx"))
        && parts.iter().any(|a| a == "mcp-remote" || a.starts_with("mcp-remote@"))
    {
        if let Some(u) = parts
            .iter()
            .find(|a| a.starts_with("https://") || a.starts_with("http://"))
        {
            return Ok(vec![build_url_server(u, None)]);
        }
    }

    let command = parts[0].clone();
    let args = parts[1..].to_vec();
    let pkg_hint = args
        .iter()
        .rev()
        .find(|a| !a.starts_with('-'))
        .cloned()
        .unwrap_or_else(|| command.clone());
    let slug = pkg_hint
        .split('/')
        .last()
        .unwrap_or(&pkg_hint)
        .trim_start_matches('@')
        .replace("mcp-server-", "")
        .replace("-mcp-server", "")
        .replace("-mcp", "");
    let name = title_case(if slug.is_empty() { "Local MCP" } else { &slug });
    let lower = trimmed.to_ascii_lowercase();

    Ok(vec![McpServerConfig {
        id: if slug.is_empty() {
            format!("mcp-{}", now_ms())
        } else {
            slug
        },
        name,
        provider_hint: detect_provider_hint(&lower),
        transport: "stdio".to_string(),
        enabled: true,
        command,
        args,
        env: HashMap::new(),
        url: String::new(),
        headers: HashMap::new(),
        oauth: None,
        timeout_seconds: 120,
        cached_tools: Vec::new(),
        last_connected_ms: None,
        last_server_info: None,
        last_error: None,
        allow_private_network: false,
    }
    .sanitized()])
}

fn build_url_server(url: &str, explicit_name: Option<&str>) -> McpServerConfig {
    let authority = url
        .split("://")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or("custom");
    let host = authority.split(':').next().unwrap_or("custom");
    let clean_host = host
        .trim_start_matches("mcp.")
        .trim_start_matches("api.")
        .trim_start_matches("www.");
    let base_slug = clean_host.split('.').next().unwrap_or("custom");
    // S3 fix: prevent cross-host ID collisions (e.g. mcp.foo.com vs api.foo.evil.net) by hashing full origin
    let id = if let Some(name) = explicit_name {
        name.to_string()
    } else {
        let origin_str = url_origin(url).unwrap_or_else(|| url.to_string());
        let h = sha256_bytes(origin_str.to_ascii_lowercase().as_bytes());
        format!("{base_slug}-{:02x}{:02x}{:02x}", h[0], h[1], h[2])
    };
    let display = explicit_name
        .map(title_case)
        .unwrap_or_else(|| title_case(base_slug));
    let lower = format!("{id} {url}").to_ascii_lowercase();

    McpServerConfig {
        id,
        name: display,
        provider_hint: detect_provider_hint(&lower),
        transport: "http".to_string(),
        enabled: true,
        command: String::new(),
        args: Vec::new(),
        env: HashMap::new(),
        url: url.to_string(),
        headers: HashMap::new(),
        oauth: None,
        timeout_seconds: 120,
        cached_tools: Vec::new(),
        last_connected_ms: None,
        last_server_info: None,
        last_error: None,
        allow_private_network: false,
    }
    .sanitized()
}

/// Safely opens an http/https URL in the user's default browser without shell execution.
pub fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    validate_http_url(trimmed, true)?;
    #[cfg(target_os = "macos")]
    {
        crate::cli_command("/usr/bin/open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        // S8 fix: rundll32 passes URL directly without cmd.exe shell parsing (&, |, ^ safe)
        crate::cli_command("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        crate::cli_command("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }
}

fn write_oauth_html_response(
    stream: &mut std::net::TcpStream,
    ok: bool,
    server_name: &str,
    subtitle: &str,
) {
    let esc_name = escape_html(server_name);
    let esc_sub = escape_html(subtitle);
    let (badge_bg, badge_fg, icon, title) = if ok {
        (
            "rgba(16,185,129,0.16)",
            "#34d399",
            "✓",
            format!("Connected to {esc_name}"),
        )
    } else {
        (
            "rgba(239,68,68,0.16)",
            "#f87171",
            "!",
            format!("Could not connect to {esc_name}"),
        )
    };

    let html = format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>NeuralChroma — {title}</title>
<style>
  body {{ margin:0; min-height:100vh; display:grid; place-items:center; background:#0d1017;
          color:#f1f5f9; font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display',sans-serif; }}
  .card {{ max-width:420px; padding:34px 32px; border-radius:20px; text-align:center;
           background:linear-gradient(180deg,#181c26,#12151e);
           border:1px solid rgba(255,255,255,0.1); box-shadow:0 28px 80px rgba(0,0,0,0.65); }}
  .badge {{ width:54px; height:54px; border-radius:16px; margin:0 auto 18px; display:grid;
            place-items:center; font-size:26px; font-weight:700; background:{badge_bg}; color:{badge_fg}; }}
  h1 {{ margin:0 0 8px; font-size:20px; font-weight:680; letter-spacing:-0.02em; }}
  p {{ margin:0; font-size:14px; line-height:1.5; color:#94a3b8; }}
  .brand {{ margin-top:22px; font-size:11px; letter-spacing:0.08em; text-transform:uppercase; color:#64748b; }}
</style></head>
<body><div class="card">
  <div class="badge">{icon}</div>
  <h1>{title}</h1>
  <p>{esc_sub}</p>
  <div class="brand">NeuralChroma · The AI-Age Image Studio</div>
</div></body></html>"#
    );

    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn extract_www_auth_param(header: &str, key: &str) -> Option<String> {
    let needle = format!("{key}=");
    let lower = header.to_ascii_lowercase();
    let idx = lower.find(&needle)?;
    let rest = &header[idx + needle.len()..];
    if let Some(after_quote) = rest.strip_prefix('"') {
        let end = after_quote.find('"')?;
        Some(after_quote[..end].to_string())
    } else {
        let end = rest.find([',', ' ']).unwrap_or(rest.len());
        Some(rest[..end].trim().to_string())
    }
}

fn random_bytes(len: usize) -> Vec<u8> {
    let mut buf = vec![0u8; len];
    // S8 fix: cross-platform OS CSPRNG (macOS SecRandomCopyBytes, Windows BCryptGenRandom, Linux getrandom)
    if getrandom::getrandom(&mut buf).is_ok() {
        return buf;
    }
    if let Ok(mut f) = fs::File::open("/dev/urandom") {
        if f.read_exact(&mut buf).is_ok() {
            return buf;
        }
    }
    let mut seed = now_ms() ^ ((std::process::id() as u64) << 32);
    for b in &mut buf {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        *b = (seed >> 24) as u8;
    }
    buf
}

fn base64url_encode(input: &[u8]) -> String {
    crate::mcp::base64_encode(input)
        .replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_string()
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_query_string(q: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(url_decode(k), url_decode(v));
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wave2_oauth_rejects_private_discovery_and_token_urls() {
        let local = "http://127.0.0.1:8181/mcp";
        assert!(validate_oauth_url("http://localhost:8181/token", local).is_err());
        assert!(validate_oauth_url("http://127.0.0.1:8181/token", local).is_ok());
        let lan = "http://192.168.1.50:8188/mcp";
        assert!(validate_oauth_url("http://192.168.1.50:8188/token", lan).is_ok());
        assert!(validate_oauth_url("http://192.168.1.50:8189/token", lan).is_err());
        assert!(validate_oauth_url(local, "https://example.com").is_err());
        assert!(validate_oauth_url("https://localhost/token", "https://example.com").is_err());
        assert!(crate::mcp::validate_browser_destination(local, local).is_ok());
        assert!(crate::mcp::validate_browser_destination(local, "https://example.com").is_err());
        for url in ["https://169.254.169.254/metadata", "https://10.0.0.1/token",
            "https://[::ffff:192.168.1.1]/register", "https://[fd00::1]/oauth", "https://0x0a000001/token"] {
            assert!(validate_oauth_url(url, local).is_err());
            assert!(crate::mcp::validate_browser_destination(url, local).is_err());
        }
    }

    #[test]
    fn oauth_2_1_pkce_dynamic_registration_and_token_refresh_end_to_end() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}");
        let base_for_srv = base.clone();

        // Shared expected PKCE challenge stored when /authorize is hit
        let challenge_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let challenge_srv = Arc::clone(&challenge_slot);
        let stop_srv = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop_srv);
        listener.set_nonblocking(true).unwrap();

        let server_thread = thread::spawn(move || {
            while !stop_flag.load(Ordering::SeqCst) {
                let mut stream = match listener.accept() {
                    Ok((s, _)) => s,
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    Err(_) => break,
                };
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut raw = vec![0u8; 16384];
                let n = stream.read(&mut raw).unwrap_or(0);
                let req = String::from_utf8_lossy(&raw[..n]).to_string();
                let first_line = req.lines().next().unwrap_or("");
                let method = first_line.split_whitespace().next().unwrap_or("");
                let target = first_line.split_whitespace().nth(1).unwrap_or("/");
                let body = req.split("\r\n\r\n").nth(1).unwrap_or("");

                if target == "/.well-known/oauth-protected-resource/mcp"
                    || target == "/.well-known/oauth-protected-resource"
                {
                    let payload = json!({
                        "resource": format!("{base_for_srv}/mcp"),
                        "authorization_servers": [base_for_srv],
                        "scopes_supported": ["images:write"]
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if target == "/.well-known/oauth-authorization-server" {
                    let payload = json!({
                        "issuer": base_for_srv,
                        "authorization_endpoint": format!("{base_for_srv}/authorize"),
                        "token_endpoint": format!("{base_for_srv}/token"),
                        "registration_endpoint": format!("{base_for_srv}/register")
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if method == "POST" && target == "/register" {
                    let payload = json!({ "client_id": "dyn-client-42" }).to_string();
                    let resp = format!(
                        "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if method == "GET" && target.starts_with("/authorize?") {
                    let q = target.split_once('?').unwrap().1;
                    let p = parse_query_string(q);
                    assert_eq!(p.get("client_id").map(String::as_str), Some("dyn-client-42"));
                    assert_eq!(p.get("code_challenge_method").map(String::as_str), Some("S256"));
                    *challenge_srv.lock().unwrap() = p.get("code_challenge").cloned();
                    let redirect = format!(
                        "{}?code=authcode-999&state={}",
                        p.get("redirect_uri").unwrap(),
                        p.get("state").unwrap()
                    );
                    let resp = format!(
                        "HTTP/1.1 302 Found\r\nLocation: {redirect}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if method == "POST" && target == "/token" {
                    let p = parse_query_string(body.trim());
                    let grant = p.get("grant_type").map(String::as_str).unwrap_or("");
                    let payload = if grant == "authorization_code" {
                        let verifier = p.get("code_verifier").unwrap();
                        let computed = base64url_encode(&sha256_bytes(verifier.as_bytes()));
                        let expected = challenge_srv.lock().unwrap().clone().unwrap();
                        assert_eq!(computed, expected, "PKCE S256 verifier must match challenge");
                        json!({
                            "access_token": "tok-initial-1",
                            "refresh_token": "ref-1",
                            "expires_in": 3600
                        })
                    } else {
                        assert_eq!(grant, "refresh_token");
                        assert_eq!(p.get("refresh_token").map(String::as_str), Some("ref-1"));
                        json!({
                            "access_token": "tok-refreshed-2",
                            "refresh_token": "ref-2",
                            "expires_in": 3600
                        })
                    }
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if target == "/mcp" {
                    let has_tok1 = req.contains("Bearer tok-initial-1");
                    let has_tok2 = req.contains("Bearer tok-refreshed-2");
                    if !has_tok1 && !has_tok2 {
                        let resp = format!(
                            "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Bearer resource_metadata=\"{base_for_srv}/.well-known/oauth-protected-resource/mcp\"\r\nContent-Length: 12\r\nConnection: close\r\n\r\nUnauthorized"
                        );
                        let _ = stream.write_all(resp.as_bytes());
                        continue;
                    }
                    let parsed: Value = serde_json::from_str(body.trim()).unwrap_or(Value::Null);
                    let rpc_m = parsed.get("method").and_then(Value::as_str).unwrap_or("");
                    let id = parsed.get("id").and_then(Value::as_u64).unwrap_or(0);
                    if rpc_m == "notifications/initialized" {
                        let _ = stream.write_all(
                            b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                    } else if rpc_m == "initialize" {
                        let payload = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": "MockOAuthMCP", "version": "1.0" } }
                        })
                        .to_string();
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            payload.len(),
                            payload
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    } else if rpc_m == "tools/list" {
                        let payload = json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "tools": [{ "name": "magnific_upscale", "description": "4x Upscale" }] }
                        })
                        .to_string();
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            payload.len(),
                            payload
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                }
            }
        });

        let tmp = std::env::temp_dir().join(format!("neuralchroma-mcp-oauth-test-{}", now_ms()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let cfg = build_url_server(&format!("{base}/mcp"), Some("MagnificMock"));

        // 1. First unauthenticated connect must report auth_required + oauth_supported!
        let unauth = connect_and_list_tools(&tmp, cfg.clone());
        assert!(!unauth.ok);
        assert!(unauth.auth_required, "must detect 401 auth required");
        assert!(unauth.oauth_supported, "must discover OAuth 2.1 metadata");

        // 2. Start OAuth flow without launching real OS browser, then simulate browser redirect
        let mgr = McpOAuthManager::new();
        let _ = mgr.start_sign_in(tmp.clone(), unauth.server.clone(), false).unwrap();

        let auth_url = loop {
            if let Some(s) = mgr.current_session() {
                if let Some(u) = s.authorize_url {
                    break u;
                }
                assert_ne!(s.state, "failed", "OAuth discovery failed: {:?}", s.error);
            }
            thread::sleep(Duration::from_millis(30));
        };

        // The browser follows the callback to its own ephemeral loopback port.
        // The production discovery client must never follow such a redirect.
        let browser = ureq::AgentBuilder::new().try_proxy_from_env(false).build();
        let callback = browser.get(&auth_url).call().unwrap();
        assert_eq!(callback.status(), 200);
        let cb_html = callback.into_string().unwrap();
        assert!(cb_html.contains("Connected to"));

        // Wait for background OAuth thread to complete token exchange + tool discovery
        let done_sess = loop {
            let s = mgr.current_session().unwrap();
            if s.state == "completed" || s.state == "failed" {
                break s;
            }
            thread::sleep(Duration::from_millis(30));
        };
        assert_eq!(done_sess.state, "completed", "OAuth failed: {:?}", done_sess.error);
        let conn = done_sess.connect_result.unwrap();
        assert!(conn.ok);
        assert_eq!(conn.tools.len(), 1);
        assert_eq!(conn.tools[0].name, "magnific_upscale");

        // 3. Test transparent refresh_token rotation!
        let mut srv = conn.server;
        assert!(maybe_refresh_oauth_token(&tmp, &mut srv, true));
        assert_eq!(
            srv.oauth.as_ref().and_then(|o| o.access_token.as_deref()),
            Some("tok-refreshed-2")
        );

        stop_srv.store(true, Ordering::SeqCst);
        let _ = server_thread.join();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn legacy_sse_mcp_endpoint_discovers_tools() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        let (sse_tx, sse_rx) = std::sync::mpsc::channel::<String>();

        let server_thread = thread::spawn(move || {
            // Connection 1: GET /sse stays open streaming events
            let (mut sse_stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = sse_stream.read(&mut buf);
            let hdr = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n\r\nevent: endpoint\ndata: /messages?sid=abc\n\n";
            let _ = sse_stream.write_all(hdr.as_bytes());
            let _ = sse_stream.flush();

            // Forward responses pushed by POST handler onto SSE stream
            let sse_writer = thread::spawn(move || {
                while let Ok(msg) = sse_rx.recv() {
                    let frame = format!("event: message\ndata: {msg}\n\n");
                    if sse_stream.write_all(frame.as_bytes()).is_err() {
                        break;
                    }
                    let _ = sse_stream.flush();
                }
            });

            // Handle POST /messages?sid=abc for initialize, initialized, tools/list
            for _ in 0..3 {
                let Ok((mut post_stream, _)) = listener.accept() else {
                    break;
                };
                let _ = post_stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut raw_post = Vec::new();
                let mut pbuf = [0u8; 4096];
                let mut hdr_end: Option<usize> = None;
                let mut clen: usize = 0;
                loop {
                    match post_stream.read(&mut pbuf) {
                        Ok(0) => break,
                        Ok(n) => {
                            raw_post.extend_from_slice(&pbuf[..n]);
                            if hdr_end.is_none() {
                                if let Some(pos) = raw_post.windows(4).position(|w| w == b"\r\n\r\n") {
                                    hdr_end = Some(pos + 4);
                                    let hdr = String::from_utf8_lossy(&raw_post[..pos]);
                                    for l in hdr.lines() {
                                        if let Some((k, v)) = l.split_once(':') {
                                            if k.trim().eq_ignore_ascii_case("content-length") {
                                                clen = v.trim().parse().unwrap_or(0);
                                            }
                                        }
                                    }
                                }
                            }
                            if let Some(end) = hdr_end {
                                if raw_post.len() >= end + clen {
                                    break;
                                }
                            }
                        }
                        Err(_) => break,
                    }
                }
                let req = String::from_utf8_lossy(&raw_post);
                let body = req.split("\r\n\r\n").nth(1).unwrap_or("");
                let val: Value = serde_json::from_str(body.trim()).unwrap_or(Value::Null);
                let method = val.get("method").and_then(Value::as_str).unwrap_or("");
                let id = val.get("id").and_then(Value::as_u64).unwrap_or(0);
                let _ = post_stream.write_all(
                    b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
                if method == "initialize" {
                    let _ = sse_tx.send(
                        json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"ReplicateMockSSE","version":"1.0"}}})
                            .to_string(),
                    );
                } else if method == "tools/list" {
                    let _ = sse_tx.send(
                        json!({"jsonrpc":"2.0","id":id,"result":{"tools":[{"name":"flux_pro","description":"Run Flux Pro"}]}})
                            .to_string(),
                    );
                }
            }
            drop(sse_tx);
            let _ = sse_writer.join();
        });

        let tmp = std::env::temp_dir().join(format!("neuralchroma-mcp-sse-test-{}", now_ms()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let cfg = build_url_server(&format!("http://{addr}/sse"), Some("ReplicateMock"));
        let conn = connect_and_list_tools(&tmp, cfg);
        assert!(conn.ok, "legacy SSE failed: {:?}", conn.error);
        assert_eq!(conn.tools.len(), 1);
        assert_eq!(conn.tools[0].name, "flux_pro");

        let _ = server_thread.join();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn local_app_scanner_and_quick_connect_parser() {
        let tmp = std::env::temp_dir().join(format!("neuralchroma-mcp-scan-test-{}", now_ms()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let claude_cfg = tmp.join("claude_desktop_config.json");
        fs::write(
            &claude_cfg,
            r#"{
              "mcpServers": {
                "magnific": {
                  "command": "npx",
                  "args": ["-y", "mcp-remote", "https://mcp.magnific.com"]
                },
                "hedra": {
                  "url": "https://mcp.hedra.com",
                  "headers": { "Authorization": "Bearer super-secret-do-not-leak" }
                }
              }
            }"#,
        )
        .unwrap();

        let discovered = scan_local_mcp_paths(&tmp, &[("Claude Desktop", claude_cfg.clone())]);
        assert_eq!(discovered.len(), 2);
        let mag = discovered.iter().find(|d| d.server_id == "magnific").unwrap();
        // Verify mcp-remote was unwrapped cleanly into native HTTP!
        assert_eq!(mag.transport, "http");
        assert_eq!(mag.endpoint_preview, "https://mcp.magnific.com");
        // Verify no secret leaked into preview JSON!
        let serialized = serde_json::to_string(&discovered).unwrap();
        assert!(!serialized.contains("super-secret-do-not-leak"));

        // Verify `claude mcp add` one-liner parsing!
        let parsed = parse_quick_connect_input(
            "claude mcp add --transport http --scope user fal https://mcp.fal.ai/mcp-relay",
        )
        .unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].id, "fal");
        assert_eq!(parsed[0].url, "https://mcp.fal.ai/mcp-relay");
        assert_eq!(parsed[0].provider_hint, "fal");

        // Security (#1): verify endpoint_preview redacts CLI secrets, URL query strings, and userinfo,
        // and that import_local_mcp_servers_allowlisted rejects non-allowlisted config paths!
        let sensitive_cfg = tmp.join("cursor_mcp.json");
        fs::write(
            &sensitive_cfg,
            r#"{
              "mcpServers": {
                "cli_tool": {
                  "command": "/usr/local/bin/my-mcp",
                  "args": ["--api-key=DO_NOT_LEAK_ARG"]
                },
                "query_http": {
                  "url": "https://user:pass@api.example.com/mcp?api_key=DO_NOT_LEAK_QUERY#frag"
                }
              }
            }"#,
        )
        .unwrap();
        let sensitive_found = scan_local_mcp_paths(&tmp, &[("Cursor", sensitive_cfg.clone())]);
        let dump = serde_json::to_string(&sensitive_found).unwrap();
        assert!(!dump.contains("DO_NOT_LEAK_ARG"), "stdio args leaked into preview: {dump}");
        assert!(!dump.contains("DO_NOT_LEAK_QUERY"), "URL query leaked into preview: {dump}");
        assert!(!dump.contains("user:pass"), "URL userinfo leaked into preview: {dump}");
        let cli_item = sensitive_found.iter().find(|d| d.server_id == "cli_tool").unwrap();
        assert_eq!(cli_item.endpoint_preview, "my-mcp (+1 arg)");
        let http_item = sensitive_found.iter().find(|d| d.server_id == "query_http").unwrap();
        assert_eq!(http_item.endpoint_preview, "https://api.example.com/mcp");

        let disallowed_import = import_local_mcp_servers_allowlisted(
            &tmp,
            &[LocalMcpImportPick {
                config_path: sensitive_cfg.display().to_string(),
                server_id: "cli_tool".to_string(),
            }],
            &[fs::canonicalize(&claude_cfg).unwrap()],
        );
        assert!(
            disallowed_import.is_err(),
            "non-allowlisted config_path must be rejected by import_local_mcp_servers"
        );

        let _ = fs::remove_dir_all(&tmp);
    }
}
