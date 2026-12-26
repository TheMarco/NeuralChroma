// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_neuralchroma_mcp_rpc(
    emit_event: &dyn Fn(AgentDocumentEvent<'_>),
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    config_dir: &Path,
    method: &str,
    path: &str,
    body: &str,
    mcp_session: Option<&str>,
) -> (u16, String, String) {
    if method == "GET" && path == "/health" {
        return (
            200,
            "application/json".into(),
            json!({
                "ok": true,
                "server": "neuralchroma-mcp",
                "version": env!("NC_APP_VERSION"),
                "skillCount": agent.list_skills().len()
            })
            .to_string(),
        );
    }
    if method != "POST" {
        return (
            404,
            "application/json".into(),
            json!({ "error": "Use POST /mcp for Streamable HTTP MCP or GET /health" }).to_string(),
        );
    }

    if let Ok(mut c) = agent.request_count.lock() {
        *c += 1;
    }

    let req: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => {
            return (
                400,
                "application/json".into(),
                json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": format!("Parse error: {e}") } }).to_string(),
            );
        }
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let rpc_method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
    let work_dir = config_dir.join("agent-work");

    let resolve_tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
    // Only pure queries may fall back to the active tab without an MCP session.
    // Both visual_diff aliases execute arbitrary steps, as do dynamic skills.
    let resolve_is_mutating = rpc_method == "tools/call"
        && !matches!(
            resolve_tool_name,
            "neuralchroma_scene_graph"
                | "aimp_scene_graph"
                | "neuralchroma_render_annotated"
                | "aimp_render_annotated"
                | "neuralchroma_export_preview"
                | "neuralchroma_sample_and_histogram"
                | "neuralchroma_list_commands"
                | "aimp_list_commands"
                | "neuralchroma_describe_command"
                | "neuralchroma_list_documents"
                | "neuralchroma_documents_list"
                | "neuralchroma_provenance_report"
                | "aimp_provenance_report"
                | "neuralchroma_list_fonts"
        );
    let resolve_doc = || {
        resolve_mcp_document(
            worker,
            agent,
            mcp_session,
            &params["arguments"],
            resolve_is_mutating,
        )
    };
    let session_request = |command: &str, args: Value| -> Result<(String, Value), String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let (session, env) = host
            .request_in_live_session(command, args)
            .map_err(host_error)?;
        agent.observe_worker(mcp_session, &session, false)?;
        if env["ok"] != true {
            return Err(worker_step_error(&env));
        }
        Ok((session, env))
    };
    let discover_documents = || -> Result<_, String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let (session, docs) = worker_documents_in_session(&mut host)?;
        let bound = agent.observe_worker(mcp_session, &session, true)?;
        Ok((session, docs, bound))
    };
    let provenance = || match resolve_doc() {
        Ok(binding) => Ok(agent.list_provenance(
            &binding.worker_session,
            Some((&binding.document, binding.incarnation)),
        )),
        Err(msg) if msg.starts_with("No open document") => {
            let host = worker.lock().map_err(|_| "Worker lock poisoned")?;
            let session = host.session_id().ok_or(agent_server::STALE_SESSION)?;
            agent.observe_worker(mcp_session, session, false)?;
            Ok(agent.list_provenance(session, None))
        }
        Err(msg) => Err(msg),
    };
    let mcp_error = |message: String| {
        if message.contains("STALE_SESSION:") {
            agent_server::STALE_SESSION.to_owned()
        } else {
            message
        }
    };
    let execute_steps = |binding: &AgentSessionBinding, steps: &[Value], atomic: bool| {
        execute_agent_steps_core(
            worker,
            agent,
            &work_dir,
            &binding.document,
            binding.incarnation,
            steps,
            "external-agent",
            atomic,
            None,
            Some(&binding.worker_session),
            mcp_session,
            emit_event,
        )
    };
    let direct_request = |binding: &AgentSessionBinding, command: &str, args: Value| {
        let env = {
            let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
            binding.request(&mut host, command, args)?
        };
        check_mcp_response(worker, binding, &env, emit_event)?;
        Ok::<_, String>(env)
    };
    let emit_edit = |snapshot: &Value, env: &Value| {
        let data = &env["data"];
        let dirty = data["dirtyRegions"]
            .as_array()
            .filter(|_| data["snapshot"]["revision"] == snapshot["revision"])
            .map(Vec::as_slice);
        emit_event(AgentDocumentEvent::Updated {
            snapshot,
            dirty,
            count: 1,
            restored_at: restoration_stamp(env),
        });
    };

    let result_json = match rpc_method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2025-03-26",
                "serverInfo": { "name": "neuralchroma-local-mcp", "version": env!("NC_APP_VERSION") },
                "instructions": agent_server::mcp_server_instructions(),
                "capabilities": {
                    "tools": { "listChanged": true },
                    "resources": {},
                    "prompts": {}
                }
            }
        }),
        "notifications/initialized" | "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "resources/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "resources": agent_server::build_mcp_resources_list() }
        }),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
            let read_res: Result<Value, String> = match uri {
                "neuralchroma://canvas/scene-graph.json" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let graph = agent_server::compact_scene_graph(&snap);
                    Ok(json!({
                        "contents": [{
                            "uri": uri,
                            "mimeType": "application/json",
                            "text": serde_json::to_string_pretty(&graph).unwrap_or_default()
                        }]
                    }))
                }),
                "neuralchroma://canvas/preview.png" => resolve_doc().and_then(|binding| {
                    let (w, h, rgba) = binding.capture(worker, &work_dir)?;
                    let (_ow, _oh, png, _legend) = agent_server::render_annotated_som_png(
                        &|| Ok(()),
                        w,
                        h,
                        &rgba,
                        &[],
                        1024,
                        false,
                    )?;
                    Ok(json!({
                        "contents": [{
                            "uri": uri,
                            "mimeType": "image/png",
                            "blob": agent_server::encode_base64_str(&png)
                        }]
                    }))
                }),
                "neuralchroma://reference/commands.json" => Ok(json!({
                    "contents": [{
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": serde_json::to_string_pretty(&agent_server::describe_protocol_commands(None)).unwrap_or_default()
                    }]
                })),
                "neuralchroma://provenance.json" => provenance().map(|log| {
                    json!({
                        "contents": [{
                            "uri": uri,
                            "mimeType": "application/json",
                            "text": serde_json::to_string_pretty(&log).unwrap_or_default()
                        }]
                    })
                }),
                _ => Err(format!("Unknown MCP resource URI '{uri}'")),
            };
            match read_res {
                Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                Err(msg) => {
                    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32002, "message": mcp_error(msg) } })
                }
            }
        }
        "prompts/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "prompts": agent_server::build_mcp_prompts_list() }
        }),
        "prompts/get" => {
            let pname = params.get("name").and_then(Value::as_str).unwrap_or("");
            let pargs = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match agent_server::get_mcp_prompt(pname, &pargs) {
                Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                Err(msg) => {
                    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": msg } })
                }
            }
        }
        "tools/list" => {
            let skills = agent.list_skills();
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": agent_server::build_mcp_tools_list(&skills) }
            })
        }
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            let resolve_layer_for_tool = |snap: &Value, args: &Value| -> Result<String, String> {
                let target = args
                    .get("layer")
                    .or_else(|| args.get("layerId"))
                    .and_then(Value::as_str);
                let active_lid = agent.active_layer(snap);
                agent_server::resolve_target_layer_id(snap, target, active_lid.as_deref())
            };

            let tool_res: Result<Vec<Value>, String> = match tool_name {
                // --- 11 New High-Level Typed Semantic Tools (Agent DX 2.0) ---
                "neuralchroma_create_document" => (|| -> Result<Vec<Value>, String> {
                    let width = args.get("width").and_then(Value::as_i64).ok_or("Missing integer 'width'")?;
                    let height = args.get("height").and_then(Value::as_i64).ok_or("Missing integer 'height'")?;
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Untitled.xcf");
                    let background = args.get("background").and_then(Value::as_str).unwrap_or("transparent");
                    let precision = args.get("precision").and_then(Value::as_str).unwrap_or("u8-non-linear");
                    let create_args = json!({
                        "name": name,
                        "width": width,
                        "height": height,
                        "background": background,
                        "precision": precision
                    });
                    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                    let (worker_session, env) = host.request_in_live_session("document.create", create_args)
                        .map_err(host_error)?;
                    if env["ok"] != true { return Err(worker_step_error(&env)) }
                    let snap = env["data"]["snapshot"].clone();
                    let doc_id = snap["document"].as_str().filter(|id| !id.is_empty())
                        .ok_or("Missing document ID")?.to_owned();
                    let inc = snap["incarnation"].as_u64().ok_or("Missing document incarnation")?;
                    let binding = AgentSessionBinding { worker_session, document: doc_id.clone(), incarnation: inc };
                    agent.observe_and_bind_document(mcp_session, &binding);
                    let top_lid = snap.pointer("/layers/0/id").and_then(Value::as_str).map(String::from);
                    agent.set_active_doc(&binding.worker_session, Some(doc_id.clone()), Some(inc), top_lid);
                    drop(host);
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: doc_id.clone(),
                        actor: "external-agent".into(),
                        action: "document.create".into(),
                        detail: format!("Created {width}x{height} '{name}'"),
                        layer_id: None,
                    });
                    emit_event(AgentDocumentEvent::Opened { snapshot: &snap });
                    let graph = agent_server::compact_scene_graph(&snap);
                    let base = vec![json!({
                        "type": "text",
                        "text": serde_json::to_string_pretty(&json!({ "ok": true, "sceneGraph": graph })).unwrap_or_default()
                    })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                })(),
                "neuralchroma_list_documents" | "neuralchroma_documents_list" => (|| -> Result<Vec<Value>, String> {
                    let (worker_session, docs, bound) = discover_documents()?;
                    let active_id = default_mcp_document(&worker_session, agent, &docs, bound).map(|(id, _)| id);
                    let enriched: Vec<Value> = docs
                        .into_iter()
                        .map(|mut d| {
                            let is_active = active_id
                                .as_deref()
                                .map(|aid| d.get("document").and_then(Value::as_str) == Some(aid))
                                .unwrap_or(false);
                            if let Some(obj) = d.as_object_mut() {
                                obj.insert("active".to_string(), json!(is_active));
                            }
                            d
                        })
                        .collect();
                    let out = json!({
                        "count": enriched.len(),
                        "activeDocument": active_id,
                        "documents": enriched
                    });
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })])
                })(),
                "neuralchroma_activate_document" | "neuralchroma_document_activate" => (|| -> Result<Vec<Value>, String> {
                    let query = document_query(args.get("document").or_else(|| args.get("name")))?;
                    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                    let (worker_session, docs) = worker_documents_in_session(&mut host)?;
                    agent.observe_first_time(mcp_session, &worker_session);
                    let (doc_id, inc) = match_document(&docs, query, true)?;
                    check_mcp_incarnation(&args, inc)?;
                    let snap = fetch_snapshot_locked(&mut host, Some(&worker_session), &doc_id, inc)?;
                    let binding = AgentSessionBinding { worker_session, document: doc_id.clone(), incarnation: inc };
                    agent.observe_and_bind_document(mcp_session, &binding);
                    let top_lid = snap.pointer("/layers/0/id").and_then(Value::as_str).map(String::from);
                    agent.set_active_doc(&binding.worker_session, Some(doc_id.clone()), Some(inc), top_lid);
                    drop(host);
                    emit_event(AgentDocumentEvent::Opened { snapshot: &snap });
                    let compact = json!({
                        "ok": true,
                        "document": doc_id,
                        "incarnation": inc,
                        "sceneGraph": agent_server::compact_scene_graph(&snap)
                    });
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })])
                })(),
                // Only the three discovery/rebind operations above can cross a
                // restart. Recheck on actual dispatch to close the race with restart.
                _ if mcp_session.is_some_and(|id| {
                    let host = worker.lock().unwrap_or_else(|e| e.into_inner());
                    agent.is_stale_session(id, host.session_id())
                }) => Err(agent_server::STALE_SESSION.into()),
                "neuralchroma_list_fonts" => (|| -> Result<Vec<Value>, String> {
                    let filter = args
                        .get("filter")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_ascii_lowercase())
                        .unwrap_or_default();
                    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(120).clamp(1, 500) as usize;
                    let env = session_request("text.listFonts", json!({}))?.1;
                    let all_fonts: Vec<String> = env
                        .pointer("/data/fonts")
                        .and_then(Value::as_array)
                        .map(|arr| arr.iter().filter_map(Value::as_str).map(String::from).collect())
                        .unwrap_or_default();
                    let total = all_fonts.len();
                    let filtered: Vec<String> = all_fonts
                        .into_iter()
                        .filter(|f| filter.is_empty() || f.to_ascii_lowercase().contains(&filter))
                        .take(limit)
                        .collect();
                    let out = json!({
                        "totalFonts": total,
                        "returnedCount": filtered.len(),
                        "filter": filter,
                        "fonts": filtered
                    });
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })])
                })(),
                "neuralchroma_add_text" => resolve_doc().and_then(|binding| {
                    let content = args
                        .get("text")
                        .or_else(|| args.get("content"))
                        .and_then(Value::as_str)
                        .ok_or("Missing required string 'text'")?;
                    let mut cmd_args = json!({
                        "content": content,
                        "x": args.get("x").and_then(Value::as_i64).unwrap_or(64),
                        "y": args.get("y").and_then(Value::as_i64).unwrap_or(64),
                        "fontSize": args.get("fontSize").and_then(Value::as_f64).unwrap_or(64.0),
                        "colorHex": args.get("colorHex").and_then(Value::as_str).unwrap_or("#ffffff"),
                        "justify": args.get("justify").and_then(Value::as_str).unwrap_or("left")
                    });
                    for key in [
                        "font", "name", "letterSpacing", "lineSpacing", "boxMode",
                        "boxWidth", "boxHeight", "anchorX", "anchorY", "rotation",
                        "position"
                    ] {
                        if let Some(v) = args.get(key) {
                            if !v.is_null() {
                                cmd_args[key] = v.clone();
                            }
                        }
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            cmd_args["parentId"] = pg.clone();
                        }
                    }
                    let mut steps = vec![json!({ "command": "text.create", "arguments": cmd_args, "label": format!("Add Text: {content}") })];
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "opacity.commit", "label": "Text Opacity", "arguments": { "layerId": "$lastLayer", "opacity": op.clamp(0.0, 1.0) } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Text Blend Mode: {mode}"), "arguments": { "layerId": "$lastLayer", "mode": mode } }));
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let layer_id = out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "layerId": layer_id, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_add_shape" => resolve_doc().and_then(|binding| {
                    let kind = args.get("kind").and_then(Value::as_str).ok_or("Missing required 'kind' (rect|rounded-rect|ellipse|line|arrow|polygon|polyline|path)")?;
                    let mut cmd_args = serde_json::Map::new();
                    cmd_args.insert("kind".into(), json!(kind));
                    for key in [
                        "x", "y", "width", "height", "x1", "y1", "x2", "y2",
                        "points", "closed", "svgPath", "fillRule",
                        "rotation", "pivotX", "pivotY",
                        "fillHex", "fillOpacity", "fillEnabled", "fillGradient", "fillPattern",
                        "strokeHex", "strokeOpacity", "strokeEnabled", "strokeWidth",
                        "dashArray", "dashOffset", "lineCap", "lineJoin", "miterLimit",
                        "cornerRadius", "name", "position"
                    ] {
                        if let Some(v) = args.get(key) {
                            if !v.is_null() {
                                cmd_args.insert(key.into(), v.clone());
                            }
                        }
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            cmd_args.insert("parentId".into(), pg.clone());
                        }
                    }
                    let mut steps = vec![json!({ "command": "shape.create", "arguments": Value::Object(cmd_args), "label": format!("Add Shape ({kind})") })];
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "opacity.commit", "label": "Shape Opacity", "arguments": { "layerId": "$lastLayer", "opacity": op.clamp(0.0, 1.0) } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Shape Blend Mode: {mode}"), "arguments": { "layerId": "$lastLayer", "mode": mode } }));
                    }
                    if let Some(clip) = args.get("clipToBelow").and_then(Value::as_bool) {
                        steps.push(json!({ "command": "layer.setClipping", "label": "Shape Clipping Mask", "arguments": { "layerId": "$lastLayer", "clipped": clip } }));
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let layer_id = out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "layerId": layer_id, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_fill_gradient" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let create_layer = args.get("createLayer").and_then(Value::as_bool).unwrap_or(false);
                    let clip_to_below = args.get("clipToBelow").and_then(Value::as_bool).unwrap_or(false);
                    let target_comp = args.get("target").and_then(Value::as_str).unwrap_or("layer");
                    let canvas_w = snap.get("width").and_then(Value::as_f64).unwrap_or(1024.0);
                    let canvas_h = snap.get("height").and_then(Value::as_f64).unwrap_or(1024.0);

                    let mut steps: Vec<Value> = Vec::new();
                    let anchor_lid = if args.get("layer").is_some() || args.get("layerId").is_some() || !create_layer {
                        Some(resolve_layer_for_tool(&snap, &args)?)
                    } else {
                        None
                    };

                    let grad_layer_ref = if create_layer {
                        let lname = args.get("name").and_then(Value::as_str).unwrap_or("Gradient Fill");
                        let mut create_args = json!({
                            "kind": "layer",
                            "name": lname,
                            "fill": "transparent"
                        });
                        if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                            if !pg.is_null() {
                                create_args["parentId"] = pg.clone();
                                create_args["position"] = json!(0);
                            }
                        } else if clip_to_below {
                            if let Some(ref alid) = anchor_lid {
                                if let Some((parent, idx)) = find_layer_position(&snap, alid) {
                                    if let Some(p) = parent {
                                        create_args["parentId"] = json!(p);
                                    }
                                    create_args["position"] = json!(idx);
                                }
                            }
                        }
                        steps.push(json!({ "command": "layer.create", "saveAs": "$gradLayer", "label": format!("Create Gradient Layer: {lname}"), "arguments": create_args }));
                        "$gradLayer".to_string()
                    } else {
                        anchor_lid.clone().ok_or("Missing target 'layer'")?
                    };

                    let (bx, by, bw, bh) = anchor_lid
                        .as_deref()
                        .and_then(|lid| find_layer_bounds(&snap, lid))
                        .filter(|&(_, _, w, h)| w > 1.0 && h > 1.0)
                        .unwrap_or((0.0, 0.0, canvas_w, canvas_h));

                    let (sx, sy, ex, ey) = if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                        args.get("startX").and_then(Value::as_f64),
                        args.get("startY").and_then(Value::as_f64),
                        args.get("endX").and_then(Value::as_f64),
                        args.get("endY").and_then(Value::as_f64),
                    ) {
                        (x1, y1, x2, y2)
                    } else {
                        let ang = args.get("angle").and_then(Value::as_f64).unwrap_or(180.0);
                        let rad = (ang - 90.0).to_radians();
                        let dx = rad.cos() * 0.5;
                        let dy = rad.sin() * 0.5;
                        (
                            bx + (0.5 - dx) * bw,
                            by + (0.5 - dy) * bh,
                            bx + (0.5 + dx) * bw,
                            by + (0.5 + dy) * bh,
                        )
                    };

                    let layer_op = args.get("opacity").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
                    let mut gargs = json!({
                        "layerId": grad_layer_ref,
                        "startX": sx,
                        "startY": sy,
                        "endX": ex,
                        "endY": ey,
                        "shape": args.get("shape").and_then(Value::as_str).unwrap_or("linear"),
                        "mode": args.get("mode").and_then(Value::as_str).unwrap_or("fg-bg"),
                        "fgHex": args.get("fgHex").and_then(Value::as_str).unwrap_or("#ffffff"),
                        "bgHex": args.get("bgHex").and_then(Value::as_str).unwrap_or("#000000"),
                        "target": target_comp,
                        "opacity": if create_layer { 1.0 } else { layer_op },
                        "reverse": args.get("reverse").and_then(Value::as_bool).unwrap_or(false)
                    });
                    if let Some(stops) = args.get("stops") {
                        if stops.is_array() {
                            gargs["stops"] = stops.clone();
                        }
                    }
                    steps.push(json!({ "command": "paint.gradient", "label": "Fill Gradient", "arguments": gargs }));

                    if create_layer && layer_op < 0.999 {
                        steps.push(json!({ "command": "opacity.commit", "label": "Gradient Opacity", "arguments": { "layerId": "$gradLayer", "opacity": layer_op } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Blend Mode: {mode}"), "arguments": { "layerId": grad_layer_ref, "mode": mode } }));
                    }
                    if create_layer && clip_to_below {
                        steps.push(json!({ "command": "layer.setClipping", "label": "Clip Gradient to Below", "arguments": { "layerId": "$gradLayer", "clipped": true } }));
                    }

                    let out = execute_steps(&binding, &steps, true)?;
                    let out_lid = if create_layer {
                        out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null)
                    } else {
                        json!(grad_layer_ref)
                    };
                    let compact = json!({ "ok": true, "layerId": out_lid, "target": target_comp, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_apply_layer_style" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let src_styles = args.get("styles").and_then(Value::as_object).or_else(|| args.as_object());
                    let mut styles_obj = serde_json::Map::new();
                    if let Some(src) = src_styles {
                        if let Some(gla) = src.get("globalLightAngle").and_then(Value::as_f64) {
                            styles_obj.insert("globalLightAngle".into(), json!(gla));
                        }
                        for fx_key in [
                            "dropShadow", "innerShadow", "outerGlow", "innerGlow",
                            "bevel", "stroke", "colorOverlay", "gradientOverlay"
                        ] {
                            if let Some(fx_val) = src.get(fx_key).and_then(Value::as_object) {
                                let mut fx_clone = fx_val.clone();
                                if !fx_clone.contains_key("enabled") {
                                    fx_clone.insert("enabled".into(), json!(true));
                                }
                                styles_obj.insert(fx_key.into(), Value::Object(fx_clone));
                            }
                        }
                    }
                    let steps = vec![json!({
                        "command": "layer.applyStyle",
                        "label": "Apply Layer Styles",
                        "arguments": { "layerId": lid, "styles": Value::Object(styles_obj) }
                    })];
                    let out = execute_steps(&binding, &steps, true)?;
                    let fx_lid = out.pointer("/results/0/data/fxLayerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "layerId": lid, "fxLayerId": fx_lid, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_add_adjustment_layer" | "neuralchroma_add_adjustment" => resolve_doc().and_then(|binding| {
                    let kind = args.get("kind").and_then(Value::as_str).ok_or("Missing required adjustment 'kind'")?;
                    let clip_to_below = args.get("clipToBelow").and_then(Value::as_bool).unwrap_or(false);
                    let mut adj_args = json!({ "kind": kind, "clipToBelow": clip_to_below });
                    if let Some(name) = args.get("name").and_then(Value::as_str) {
                        adj_args["name"] = json!(name);
                    }
                    if let Some(after) = args.get("afterLayer").or_else(|| args.get("afterLayerId")).and_then(Value::as_str) {
                        adj_args["afterLayerId"] = json!(after);
                    } else if clip_to_below && args.get("parentGroup").is_none() && args.get("parentId").is_none() {
                        adj_args["afterLayerId"] = json!("active");
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            adj_args["parentId"] = pg.clone();
                        }
                    }
                    if let Some(pos) = args.get("position").and_then(Value::as_i64) {
                        adj_args["position"] = json!(pos);
                    }

                    let step1 = vec![json!({ "command": "layer.addAdjustment", "label": format!("Add Adjustment ({kind})"), "arguments": adj_args })];
                    let out1 = execute_steps(&binding, &step1, true)?;
                    let new_lid = out1.pointer("/results/0/data/layerId").and_then(Value::as_str).unwrap_or("").to_string();
                    let new_fid = out1.pointer("/results/0/data/filterId").and_then(Value::as_str).unwrap_or("").to_string();

                    let mut follow_steps: Vec<Value> = Vec::new();
                    if let Some(props) = args.get("properties").and_then(Value::as_object) {
                        if !props.is_empty() && !new_lid.is_empty() && !new_fid.is_empty() {
                            follow_steps.push(json!({
                                "command": "filter.revise",
                                "label": format!("Configure {kind} Adjustment"),
                                "arguments": { "layerId": new_lid, "filterId": new_fid, "properties": Value::Object(props.clone()) }
                            }));
                        }
                    }
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        if !new_lid.is_empty() {
                            follow_steps.push(json!({ "command": "opacity.commit", "label": "Adjustment Opacity", "arguments": { "layerId": new_lid, "opacity": op.clamp(0.0, 1.0) } }));
                        }
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        if !new_lid.is_empty() {
                            follow_steps.push(json!({ "command": "layer.setMode", "label": format!("Adjustment Blend Mode: {mode}"), "arguments": { "layerId": new_lid, "mode": mode } }));
                        }
                    }
                    let final_out = if !follow_steps.is_empty() {
                        execute_steps(&binding, &follow_steps, true)?
                    } else {
                        out1
                    };
                    let compact = json!({
                        "ok": true,
                        "layerId": new_lid,
                        "filterId": new_fid,
                        "kind": kind,
                        "sceneGraph": final_out.get("sceneGraph")
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_draw_path" => resolve_doc().and_then(|binding| {
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Vector Path");
                    let closed = args.get("closed").and_then(Value::as_bool).unwrap_or(false);
                    let points = args.get("points").and_then(Value::as_array);
                    let svg_path = args.get("svgPath").and_then(Value::as_str);
                    if points.is_none() && svg_path.is_none() {
                        return Err("Provide either 'points' (Bezier anchor array) or 'svgPath' (SVG d-string).".into());
                    }
                    let stroke_opt = args.get("stroke").and_then(Value::as_object);
                    let fill_opt = args.get("fill").and_then(Value::as_object);
                    let to_sel = args.get("toSelection").and_then(Value::as_str);
                    let mask_layer = args.get("applyAsMaskOnLayer").and_then(Value::as_str);
                    let invert_mask = args.get("invertMask").and_then(Value::as_bool).unwrap_or(false);

                    let mut steps: Vec<Value> = Vec::new();
                    let mut has_native_path = false;
                    let mut created_layer_var: Option<String> = None;

                    if let Some(pts) = points {
                        has_native_path = true;
                        steps.push(json!({
                            "command": "path.create",
                            "label": format!("Create Path: {name}"),
                            "arguments": { "name": name, "closed": closed, "points": pts }
                        }));
                        if let Some(fobj) = fill_opt {
                            let create_l = fobj.get("createLayer").and_then(Value::as_bool).unwrap_or(fobj.get("layer").is_none());
                            let target_l = if create_l {
                                let lname = fobj.get("name").and_then(Value::as_str).unwrap_or(name);
                                let mut cargs = json!({ "kind": "layer", "name": lname, "fill": "transparent" });
                                if let Some(pg) = fobj.get("parentGroup") {
                                    cargs["parentId"] = pg.clone();
                                    cargs["position"] = json!(0);
                                }
                                steps.push(json!({ "command": "layer.create", "saveAs": "$pathFillLayer", "label": format!("Create Fill Layer: {lname}"), "arguments": cargs }));
                                created_layer_var = Some("$pathFillLayer".to_string());
                                "$pathFillLayer".to_string()
                            } else {
                                fobj.get("layer").and_then(Value::as_str).unwrap_or("active").to_string()
                            };
                            steps.push(json!({ "command": "path.toSelection", "label": "Path to Selection (Fill)", "arguments": { "pathId": "$lastPath", "mode": "replace" } }));
                            steps.push(json!({
                                "command": "layer.fill",
                                "label": "Fill Path",
                                "arguments": {
                                    "layerId": target_l,
                                    "colorHex": fobj.get("fillHex").and_then(Value::as_str).unwrap_or("#5ea3ff"),
                                    "opacity": fobj.get("opacity").and_then(Value::as_f64).unwrap_or(1.0)
                                }
                            }));
                            if to_sel.is_none() && mask_layer.is_none() {
                                steps.push(json!({ "command": "select.clear", "label": "Clear Path Selection", "arguments": {} }));
                            }
                        }
                        if let Some(sobj) = stroke_opt {
                            let create_l = sobj.get("createLayer").and_then(Value::as_bool).unwrap_or(sobj.get("layer").is_none() && created_layer_var.is_none());
                            let target_l = if let Some(l) = sobj.get("layer").and_then(Value::as_str) {
                                l.to_string()
                            } else if create_l {
                                let lname = sobj.get("name").and_then(Value::as_str).unwrap_or(name);
                                let mut cargs = json!({ "kind": "layer", "name": lname, "fill": "transparent" });
                                if let Some(pg) = sobj.get("parentGroup") {
                                    cargs["parentId"] = pg.clone();
                                    cargs["position"] = json!(0);
                                }
                                steps.push(json!({ "command": "layer.create", "saveAs": "$pathStrokeLayer", "label": format!("Create Stroke Layer: {lname}"), "arguments": cargs }));
                                "$pathStrokeLayer".to_string()
                            } else {
                                created_layer_var.clone().unwrap_or_else(|| "active".to_string())
                            };
                            steps.push(json!({
                                "command": "path.stroke",
                                "label": format!("Stroke Path: {name}"),
                                "arguments": {
                                    "pathId": "$lastPath",
                                    "layerId": target_l,
                                    "colorHex": sobj.get("colorHex").and_then(Value::as_str).unwrap_or("#ffffff"),
                                    "lineWidth": sobj.get("lineWidth").and_then(Value::as_f64).unwrap_or(2.5)
                                }
                            }));
                        }
                        if let Some(ml) = mask_layer {
                            steps.push(json!({ "command": "path.toSelection", "label": "Path to Selection (Mask)", "arguments": { "pathId": "$lastPath", "mode": "replace" } }));
                            steps.push(json!({
                                "command": "mask.add",
                                "label": "Apply Path as Mask",
                                "arguments": { "layerId": ml, "init": if invert_mask { "selection-inverted" } else { "selection" }, "replace": true }
                            }));
                            if to_sel.is_none() {
                                steps.push(json!({ "command": "select.clear", "label": "Clear Mask Selection", "arguments": {} }));
                            }
                        }
                        if let Some(sel_mode) = to_sel {
                            steps.push(json!({ "command": "path.toSelection", "label": "Path to Selection", "arguments": { "pathId": "$lastPath", "mode": sel_mode } }));
                        }
                    } else if let Some(d_str) = svg_path {
                        if stroke_opt.is_some() || fill_opt.is_some() {
                            let mut sargs = json!({
                                "kind": "path",
                                "svgPath": d_str,
                                "name": name,
                                "fillEnabled": fill_opt.is_some(),
                                "strokeEnabled": stroke_opt.is_some()
                            });
                            if let Some(fobj) = fill_opt {
                                if let Some(h) = fobj.get("fillHex").and_then(Value::as_str) { sargs["fillHex"] = json!(h); }
                                if let Some(op) = fobj.get("opacity").and_then(Value::as_f64) { sargs["fillOpacity"] = json!(op); }
                                if let Some(fg) = fobj.get("fillGradient") { sargs["fillGradient"] = fg.clone(); }
                                if let Some(pg) = fobj.get("parentGroup") { sargs["parentId"] = pg.clone(); sargs["position"] = json!(0); }
                            }
                            if let Some(sobj) = stroke_opt {
                                if let Some(h) = sobj.get("colorHex").and_then(Value::as_str) { sargs["strokeHex"] = json!(h); }
                                if let Some(lw) = sobj.get("lineWidth").and_then(Value::as_f64) { sargs["strokeWidth"] = json!(lw); }
                                if let Some(da) = sobj.get("dashArray") { sargs["dashArray"] = da.clone(); }
                                if let Some(lc) = sobj.get("lineCap") { sargs["lineCap"] = lc.clone(); }
                                if let Some(lj) = sobj.get("lineJoin") { sargs["lineJoin"] = lj.clone(); }
                                if let Some(pg) = sobj.get("parentGroup") { sargs["parentId"] = pg.clone(); sargs["position"] = json!(0); }
                            }
                            steps.push(json!({ "command": "shape.create", "saveAs": "$svgPathLayer", "label": format!("Draw SVG Path: {name}"), "arguments": sargs }));
                        }
                        if to_sel.is_some() || mask_layer.is_some() {
                            steps.push(json!({
                                "command": "shape.create",
                                "saveAs": "$tmpPathSel",
                                "label": "Rasterize SVG Path Silhouette",
                                "arguments": { "kind": "path", "svgPath": d_str, "name": "__tmp_path_sel", "fillEnabled": true, "fillHex": "#ffffff", "strokeEnabled": false }
                            }));
                            steps.push(json!({
                                "command": "select.fromLayerAlpha",
                                "label": "Path Silhouette to Selection",
                                "arguments": { "layerId": "$tmpPathSel", "mode": to_sel.unwrap_or("replace") }
                            }));
                            steps.push(json!({ "command": "layer.delete", "label": "Cleanup Temp Silhouette", "arguments": { "layerId": "$tmpPathSel" } }));
                            if let Some(ml) = mask_layer {
                                steps.push(json!({
                                    "command": "mask.add",
                                    "label": "Apply SVG Path as Mask",
                                    "arguments": { "layerId": ml, "init": if invert_mask { "selection-inverted" } else { "selection" }, "replace": true }
                                }));
                                if to_sel.is_none() {
                                    steps.push(json!({ "command": "select.clear", "label": "Clear Mask Selection", "arguments": {} }));
                                }
                            }
                        }
                    }

                    if steps.is_empty() {
                        return Err("Specify at least one path action ('stroke', 'fill', 'toSelection', or 'applyAsMaskOnLayer') when using 'svgPath'.".into());
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let path_id = if has_native_path {
                        out.pointer("/results/0/data/pathId").cloned().unwrap_or(Value::Null)
                    } else {
                        Value::Null
                    };
                    let compact = json!({
                        "ok": true,
                        "pathId": path_id,
                        "executed": out.get("executed"),
                        "sceneGraph": out.get("sceneGraph")
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_mask_from_selection" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let invert = args.get("invert").and_then(Value::as_bool).unwrap_or(false);
                    let feather = args.get("feather").and_then(Value::as_f64).unwrap_or(0.0);
                    let replace = args.get("replace").and_then(Value::as_bool).unwrap_or(true);
                    let clear_sel = args.get("clearSelection").and_then(Value::as_bool).unwrap_or(false);
                    let mut steps: Vec<Value> = Vec::new();
                    if feather > 0.0 {
                        steps.push(json!({
                            "command": "select.refine",
                            "label": format!("Feather Selection ({feather}px)"),
                            "arguments": { "operation": "feather", "radius": feather }
                        }));
                    }
                    steps.push(json!({
                        "command": "mask.add",
                        "label": "Mask from Selection",
                        "arguments": {
                            "layerId": lid,
                            "init": if invert { "selection-inverted" } else { "selection" },
                            "replace": replace
                        }
                    }));
                    if clear_sel {
                        steps.push(json!({ "command": "select.clear", "label": "Clear Selection", "arguments": {} }));
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let compact = json!({ "ok": true, "layerId": lid, "inverted": invert, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_group_layers" => resolve_doc().and_then(|binding| {
                    let raw_layers = args
                        .get("layers")
                        .or_else(|| args.get("layerIds"))
                        .and_then(Value::as_array)
                        .ok_or("Missing required array 'layers'")?;
                    if raw_layers.is_empty() {
                        return Err("'layers' must contain at least one layer name or layerId.".into());
                    }
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Group");
                    let mut steps = vec![json!({
                        "command": "layer.groupSelected",
                        "saveAs": "$newGroup",
                        "label": format!("Group Layers: {name}"),
                        "arguments": { "layerIds": raw_layers, "name": name }
                    })];
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            steps.push(json!({
                                "command": "layer.reorder",
                                "label": "Nest Group inside Parent",
                                "arguments": { "layerId": "$newGroup", "parentId": pg, "position": 0 }
                            }));
                        }
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let group_id = out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "groupId": group_id, "name": name, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_import_svg_as_layers" => resolve_doc().and_then(|binding| {
                    let svg_text = if let Some(s) = args.get("svg").and_then(Value::as_str) {
                        s.to_string()
                    } else if let Some(b64) = args.get("svgBase64").and_then(Value::as_str) {
                        let bytes = agent_server::decode_base64_str(b64)?;
                        String::from_utf8(bytes).map_err(|e| format!("svgBase64 is not valid UTF-8: {e}"))?
                    } else {
                        return Err("Provide either 'svg' (XML string) or 'svgBase64'.".into());
                    };
                    let snap = binding.snapshot(worker)?;
                    let cw = snap.get("width").and_then(Value::as_f64).unwrap_or(1024.0);
                    let ch = snap.get("height").and_then(Value::as_f64).unwrap_or(1024.0);
                    let compiled = svg_import::compile_svg_to_layer_steps(
                        &svg_text,
                        &svg_import::SvgImportOptions {
                            canvas_width: cw,
                            canvas_height: ch,
                            parent_group: args.get("parentGroup").or_else(|| args.get("parentId")).and_then(Value::as_str).map(String::from),
                            root_group_name: args.get("rootGroupName").and_then(Value::as_str).map(String::from),
                            offset_x: args.get("offsetX").and_then(Value::as_f64).unwrap_or(0.0),
                            offset_y: args.get("offsetY").and_then(Value::as_f64).unwrap_or(0.0),
                            scale: args.get("scale").and_then(Value::as_f64),
                            fit_to_canvas: args.get("fitToCanvas").and_then(Value::as_bool).unwrap_or(false),
                        },
                    )?;
                    let svg_atomic = compiled.steps.len() <= MAX_ATOMIC_STEPS;
                    if !svg_atomic {
                        for (idx, step) in compiled.steps.iter().enumerate() {
                            validate_agent_step(step, "external-agent", None, false)
                                .map_err(|err| format!("SVG import preflight step {}: {err}", idx + 1))?;
                        }
                    }
                    let out = execute_steps(&binding, &compiled.steps, svg_atomic)?;
                    let compact = json!({
                        "ok": true,
                        "groupsCreated": compiled.group_count,
                        "shapesCreated": compiled.shape_count,
                        "textLayersCreated": compiled.text_count,
                        "gradientsParsed": compiled.gradient_count,
                        "viewBox": compiled.view_box,
                        "executedSteps": out.get("executed"),
                        "sceneGraph": out.get("sceneGraph")
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_add_image_layer" => resolve_doc().and_then(|binding| {
                    let b64 = args.get("imageBase64").and_then(Value::as_str).ok_or("Missing required string 'imageBase64'")?;
                    let raw_bytes = agent_server::decode_base64_str(b64)?;
                    if raw_bytes.len() > 25 * 1024 * 1024 {
                        return Err("imageBase64 payload exceeds 25 MB safety limit".into());
                    }
                    let decoded = image::load_from_memory(&raw_bytes)
                        .map_err(|e| format!("Invalid PNG/JPEG/WebP/GIF image bytes in imageBase64: {e}"))?;
                    let rgba = decoded.to_rgba8();
                    let (iw, ih) = rgba.dimensions();
                    let clean_png = formats::encode_rgba_png(iw, ih, rgba.as_raw());
                    std::fs::create_dir_all(&work_dir).map_err(|e| format!("mkdir work_dir failed: {e}"))?;
                    let mut temps = TempFileGuard::default();
                    let tmp_path = temps.path(&work_dir, "agent-img", "png");
                    std::fs::write(&tmp_path, &clean_png).map_err(|e| format!("Failed writing temp layer image: {e}"))?;
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Agent Image Layer");
                    let mut paste_args = json!({
                        "path": tmp_path.display().to_string(),
                        "name": name
                    });
                    if let Some(x) = args.get("x").and_then(Value::as_i64) {
                        paste_args["x"] = json!(x);
                    }
                    if let Some(y) = args.get("y").and_then(Value::as_i64) {
                        paste_args["y"] = json!(y);
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")).and_then(Value::as_str) {
                        let snap_before = binding.snapshot(worker)?;
                        let resolved_pg = agent_server::resolve_target_layer_id(&snap_before, Some(pg), agent.active_layer(&snap_before).as_deref())?;
                        paste_args["parentId"] = json!(resolved_pg);
                    }
                    if let Some(pos) = args.get("position").and_then(Value::as_i64) {
                        paste_args["position"] = json!(pos);
                    }
                    let env = direct_request(&binding, "layer.pastePng", paste_args)?;
                    agent.record_undo(mcp_session, &env);
                    let new_lid = env.pointer("/data/layerId").and_then(Value::as_str).map(String::from);
                    let mut follow_steps: Vec<Value> = Vec::new();
                    if let Some(ref lid) = new_lid {
                        if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                            follow_steps.push(json!({ "command": "opacity.commit", "label": "Image Layer Opacity", "arguments": { "layerId": lid, "opacity": op.clamp(0.0, 1.0) } }));
                        }
                        if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                            follow_steps.push(json!({ "command": "layer.setMode", "label": format!("Image Blend Mode: {mode}"), "arguments": { "layerId": lid, "mode": mode } }));
                        }
                        if let Some(clip) = args.get("clipToBelow").and_then(Value::as_bool) {
                            follow_steps.push(json!({ "command": "layer.setClipping", "label": "Image Clipping Mask", "arguments": { "layerId": lid, "clipped": clip } }));
                        }
                    }
                    // The paste already committed outside the optional property
                    // batch. Refresh it even if those steps fail or do no damage.
                    let pasted = match env.pointer("/data/snapshot") {
                        Some(snapshot) => snapshot.clone(),
                        None => binding.snapshot(worker)?,
                    };
                    emit_edit(&pasted, &env);
                    let snap = if follow_steps.is_empty() {
                        pasted
                    } else {
                        let fout = execute_steps(&binding, &follow_steps, true)?;
                        fout.get("snapshot").cloned().unwrap_or(Value::Null)
                    };
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: binding.document.clone(),
                        actor: "external-agent".into(),
                        action: "neuralchroma_add_image_layer".into(),
                        detail: format!("Pasted {iw}x{ih} base64 image as '{name}'"),
                        layer_id: new_lid.clone(),
                    });
                    let compact = json!({
                        "ok": true,
                        "layerId": new_lid,
                        "imageDimensions": [iw, ih],
                        "sceneGraph": agent_server::compact_scene_graph(&snap)
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_apply_filter" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let op = args.get("operation").and_then(Value::as_str).ok_or("Missing required 'operation'")?;
                    let name = args.get("name").and_then(Value::as_str).unwrap_or(op);
                    let props = args.get("properties").cloned().unwrap_or_else(|| json!({}));
                    let steps = vec![json!({
                        "command": "filter.commitLive",
                        "label": format!("Filter: {name}"),
                        "arguments": {
                            "layerId": lid,
                            "operation": op,
                            "name": name,
                            "properties": props
                        }
                    })];
                    let out = execute_steps(&binding, &steps, true)?;
                    let compact = json!({ "ok": true, "layerId": lid, "operation": op, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_adjust_layer" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let mut steps: Vec<Value> = Vec::new();
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "opacity.commit", "label": "Set Opacity", "arguments": { "layerId": lid, "opacity": op.clamp(0.0, 1.0) } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Blend Mode: {mode}"), "arguments": { "layerId": lid, "mode": mode } }));
                    }
                    if let Some(vis) = args.get("visible").and_then(Value::as_bool) {
                        steps.push(json!({ "command": "layer.setVisibility", "label": "Set Visibility", "arguments": { "layerId": lid, "visible": vis } }));
                    }
                    if let Some(clipped) = args.get("clipped").or_else(|| args.get("clipToBelow")).and_then(Value::as_bool) {
                        steps.push(json!({ "command": "layer.setClipping", "label": "Set Clipping Mask", "arguments": { "layerId": lid, "clipped": clipped } }));
                    }
                    let dx = args.get("dx").and_then(Value::as_i64).unwrap_or(0);
                    let dy = args.get("dy").and_then(Value::as_i64).unwrap_or(0);
                    if dx != 0 || dy != 0 {
                        steps.push(json!({ "command": "layer.translate", "label": format!("Move ({dx}, {dy})"), "arguments": { "layerId": lid, "dx": dx, "dy": dy } }));
                    }
                    if args.get("alignCenter").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.alignCenter", "label": "Center Layer", "arguments": { "layerId": lid } }));
                    }
                    if let Some(align_mode) = args.get("align").and_then(Value::as_str) {
                        let mut aargs = json!({ "layerId": lid, "alignment": align_mode });
                        if let Some(rel) = args.get("relativeTo").and_then(Value::as_str) {
                            aargs["relativeTo"] = json!(rel);
                        }
                        steps.push(json!({ "command": "layer.align", "label": format!("Align ({align_mode})"), "arguments": aargs }));
                    }
                    if let Some(deg) = args.get("rotateDeg").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "layer.rotate", "label": format!("Rotate {deg}°"), "arguments": { "layerId": lid, "angleDeg": deg } }));
                    }
                    if args.get("scaleX").is_some() || args.get("scaleY").is_some() {
                        let sx = args.get("scaleX").and_then(Value::as_f64).unwrap_or(1.0);
                        let sy = args.get("scaleY").and_then(Value::as_f64).unwrap_or(sx);
                        steps.push(json!({ "command": "layer.setTransform", "label": format!("Scale ({sx}x, {sy}x)"), "arguments": { "layerId": lid, "scaleX": sx, "scaleY": sy, "allowResample": true } }));
                    }
                    if let Some(target_above) = args.get("moveAbove").and_then(Value::as_str) {
                        let ref_id = agent_server::resolve_target_layer_id(&snap, Some(target_above), agent.active_layer(&snap).as_deref())?;
                        if let Some((parent, idx)) = find_layer_position(&snap, &ref_id) {
                            steps.push(json!({ "command": "layer.reorder", "label": format!("Move Above {target_above}"), "arguments": { "layerId": lid, "parentId": parent, "position": idx } }));
                        }
                    } else if let Some(target_below) = args.get("moveBelow").and_then(Value::as_str) {
                        let ref_id = agent_server::resolve_target_layer_id(&snap, Some(target_below), agent.active_layer(&snap).as_deref())?;
                        if let Some((parent, idx)) = find_layer_position(&snap, &ref_id) {
                            steps.push(json!({ "command": "layer.reorder", "label": format!("Move Below {target_below}"), "arguments": { "layerId": lid, "parentId": parent, "position": idx + 1 } }));
                        }
                    } else if args.get("parentGroup").is_some() || args.get("parentId").is_some() || args.get("moveToIndex").is_some() {
                        let (cur_parent, cur_idx) = find_layer_position(&snap, &lid).unwrap_or((None, 0));
                        let target_parent = if let Some(pg_val) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                            pg_val.clone()
                        } else {
                            cur_parent.map(Value::String).unwrap_or(Value::Null)
                        };
                        let target_pos = args.get("moveToIndex").and_then(Value::as_u64).unwrap_or(cur_idx as u64);
                        steps.push(json!({
                            "command": "layer.reorder",
                            "label": "Reorder Layer",
                            "arguments": { "layerId": lid, "parentId": target_parent, "position": target_pos }
                        }));
                    }
                    if let Some(new_name) = args.get("rename").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.rename", "label": format!("Rename to {new_name}"), "arguments": { "layerId": lid, "name": new_name } }));
                    }
                    if args.get("duplicate").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.duplicate", "label": "Duplicate Layer", "arguments": { "layerId": lid } }));
                    }
                    if args.get("mergeDown").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.mergeDown", "label": "Merge Down", "arguments": { "layerId": lid } }));
                    }
                    if args.get("delete").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.delete", "label": "Delete Layer", "arguments": { "layerId": lid } }));
                    }
                    if steps.is_empty() {
                        return Err("Specify at least one adjustment (opacity, blendMode, visible, clipped, dx/dy, align, alignCenter, rotateDeg, scaleX/scaleY, parentGroup, moveAbove, moveBelow, moveToIndex, rename, duplicate, mergeDown, delete).".into());
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let compact = json!({ "ok": true, "layerId": lid, "executed": out.get("executed"), "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_select_and_mask" => resolve_doc().and_then(|binding| {
                    let mode = args.get("mode").and_then(Value::as_str).ok_or("Missing required 'mode'")?;
                    let feather = args.get("feather").and_then(Value::as_f64).unwrap_or(0.0);
                    let inv = args.get("invertMask").and_then(Value::as_bool).unwrap_or(false);
                    let steps: Vec<Value> = match mode {
                        "rect" => vec![json!({
                            "command": "select.rect",
                            "label": "Select Rectangle",
                            "arguments": {
                                "x": args.get("x").and_then(Value::as_i64).unwrap_or(0),
                                "y": args.get("y").and_then(Value::as_i64).unwrap_or(0),
                                "width": args.get("width").and_then(Value::as_i64).ok_or("rect mode requires 'width'")?,
                                "height": args.get("height").and_then(Value::as_i64).ok_or("rect mode requires 'height'")?,
                                "feather": feather
                            }
                        })],
                        "ellipse" => vec![json!({
                            "command": "select.ellipse",
                            "label": "Select Ellipse",
                            "arguments": {
                                "x": args.get("x").and_then(Value::as_i64).unwrap_or(0),
                                "y": args.get("y").and_then(Value::as_i64).unwrap_or(0),
                                "width": args.get("width").and_then(Value::as_i64).ok_or("ellipse mode requires 'width'")?,
                                "height": args.get("height").and_then(Value::as_i64).ok_or("ellipse mode requires 'height'")?,
                                "feather": feather
                            }
                        })],
                        "lasso" => {
                            let pts = args.get("points").and_then(Value::as_array).ok_or("lasso mode requires 'points' array")?;
                            vec![json!({
                                "command": "select.lasso",
                                "label": "Lasso Selection",
                                "arguments": { "points": pts, "feather": feather }
                            })]
                        }
                        "from-layer-alpha" => {
                            let snap = binding.snapshot(worker)?;
                            let lid = resolve_layer_for_tool(&snap, &args)?;
                            vec![json!({
                                "command": "select.fromLayerAlpha",
                                "label": "Select Layer Alpha",
                                "arguments": { "layerId": lid, "mode": "replace" }
                            })]
                        }
                        "all" => vec![json!({ "command": "select.all", "label": "Select All", "arguments": {} })],
                        "clear" => vec![json!({ "command": "select.clear", "label": "Deselect", "arguments": {} })],
                        "invert" => vec![json!({ "command": "select.invert", "label": "Invert Selection", "arguments": {} })],
                        "subject" | "background" => {
                            let snap = binding.snapshot(worker)?;
                            let lid = resolve_layer_for_tool(&snap, &args)?;
                            let invert_flag = if mode == "background" { !inv } else { inv };
                            vec![json!({
                                "command": "vision.liftSubject",
                                "label": if mode == "background" { "Mask Background" } else { "Lift Subject Mask" },
                                "arguments": { "layerId": lid, "invertMask": invert_flag }
                            })]
                        }
                        "sky" => {
                            let snap = binding.snapshot(worker)?;
                            let lid = resolve_layer_for_tool(&snap, &args)?;
                            vec![json!({
                                "command": "vision.selectSky",
                                "label": "Select Sky Mask",
                                "arguments": { "layerId": lid, "invertMask": inv }
                            })]
                        }
                        other => return Err(format!("Unsupported select/mask mode '{other}' (expected rect|ellipse|all|clear|invert|subject|sky|background)")),
                    };
                    let select_atomic = !matches!(mode, "subject" | "background" | "sky");
                    let out = execute_steps(&binding, &steps, select_atomic)?;
                    let compact = json!({ "ok": true, "mode": mode, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_undo_redo" => resolve_doc().and_then(|binding| {
                    let action = args.get("action").and_then(Value::as_str).ok_or("Missing 'action' ('undo' or 'redo')")?;
                    if !matches!(action, "undo" | "redo") {
                        return Err(format!("Invalid history action '{action}'"));
                    }
                    let count = args.get("steps").and_then(Value::as_u64).unwrap_or(1).clamp(1, 20);
                    let steps = [json!({
                        "command": "history.jump", "label": action,
                        "arguments": { "direction": action, "steps": count }
                    })];
                    let out = execute_steps(&binding, &steps, false)?;
                    let compact = json!({ "ok": true, "action": action, "steps": count, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_sample_and_histogram" => resolve_doc().and_then(|binding| {
                    let mut report = serde_json::Map::new();
                    if let (Some(x), Some(y)) = (args.get("x").and_then(Value::as_i64), args.get("y").and_then(Value::as_i64)) {
                        let radius = args.get("radius").and_then(Value::as_i64).unwrap_or(1).clamp(0, 64);
                        let env = direct_request(&binding, "color.sample", json!({ "x": x, "y": y, "radius": radius, "scope": "merged" }))?;
                        report.insert("sample".into(), env.get("data").cloned().unwrap_or(Value::Null));
                    }
                    if args.get("includeHistogram").and_then(Value::as_bool).unwrap_or(true) {
                        let bins = args.get("bins").and_then(Value::as_i64).unwrap_or(64).clamp(16, 256);
                        let env = direct_request(&binding, "image.histogram", json!({ "scope": "merged", "bins": bins }))?;
                        report.insert("histogram".into(), env.get("data").cloned().unwrap_or(Value::Null));
                    }
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&Value::Object(report)).unwrap_or_default() })])
                }),
                "neuralchroma_describe_command" => {
                    let query = args.get("query").and_then(Value::as_str);
                    let desc = crate::command_schemas::describe_filtered(query, args["batchOnly"] == true);
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&desc).unwrap_or_default() })])
                }
                "neuralchroma_export_preview" => resolve_doc().and_then(|binding| {
                    let fmt = args.get("format").and_then(Value::as_str).unwrap_or("png");
                    let max_edge = args.get("maxEdge").and_then(Value::as_u64).unwrap_or(1280).clamp(128, 2048) as u32;
                    let quality = args.get("quality").and_then(Value::as_u64).unwrap_or(90).clamp(40, 100) as u8;
                    let (w, h, rgba) = binding.capture(worker, &work_dir)?;
                    let scale = (max_edge as f32 / w.max(h).max(1) as f32).min(1.0);
                    let ow = ((w as f32 * scale).round() as u32).max(1);
                    let oh = ((h as f32 * scale).round() as u32).max(1);
                    let img = image::RgbaImage::from_raw(w, h, rgba)
                        .ok_or_else(|| "Failed building preview image buffer".to_string())?;
                    let resized = if (ow, oh) != (w, h) {
                        image::imageops::resize(&img, ow, oh, image::imageops::FilterType::Triangle)
                    } else {
                        img
                    };
                    let (mime, bytes) = if fmt.eq_ignore_ascii_case("jpeg") || fmt.eq_ignore_ascii_case("jpg") {
                        let rgb = image::DynamicImage::ImageRgba8(resized).to_rgb8();
                        let mut buf = Vec::new();
                        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
                        enc.encode_image(&rgb).map_err(|e| format!("JPEG encode failed: {e}"))?;
                        ("image/jpeg", buf)
                    } else {
                        ("image/png", formats::encode_rgba_png(ow, oh, resized.as_raw()))
                    };
                    let b64 = agent_server::encode_base64_str(&bytes);
                    Ok(vec![
                        json!({ "type": "image", "mimeType": mime, "data": b64 }),
                        json!({ "type": "text", "text": json!({ "format": fmt, "mimeType": mime, "width": ow, "height": oh, "sourceWidth": w, "sourceHeight": h, "byteLength": bytes.len() }).to_string() }),
                    ])
                }),
                // --- Core Inspection, Batch, Visual Diff & Vision Power Tools ---
                "neuralchroma_scene_graph" | "aimp_scene_graph" => {
                    resolve_doc().and_then(|binding| {
                        let snap = binding.snapshot(worker)?;
                        let graph = agent_server::compact_scene_graph(&snap);
                        Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&graph).unwrap_or_default() })])
                    })
                }
                "neuralchroma_render_annotated" | "aimp_render_annotated" => resolve_doc().and_then(|binding| {
                    let max_edge = args.get("maxEdge").and_then(Value::as_u64).unwrap_or(1024) as u32;
                    let annotate = args.get("annotateLayers").and_then(Value::as_bool).unwrap_or(true);
                    let snap = binding.snapshot(worker)?;
                    let layers = snap.get("layers").and_then(Value::as_array).cloned().unwrap_or_default();
                    let (w, h, rgba) = binding.capture(worker, &work_dir)?;
                    let (ow, oh, png, legend) = agent_server::render_annotated_som_png(&|| Ok(()), w, h, &rgba, &layers, max_edge, annotate)?;
                    let b64 = agent_server::encode_base64_str(&png);
                    Ok(vec![
                        json!({ "type": "image", "mimeType": "image/png", "data": b64 }),
                        json!({ "type": "text", "text": json!({ "width": ow, "height": oh, "sourceWidth": w, "sourceHeight": h, "legend": legend }).to_string() }),
                    ])
                }),
                "neuralchroma_batch_execute" | "aimp_batch_execute" => resolve_doc().and_then(|binding| {
                    let steps = args
                        .get("steps")
                        .and_then(Value::as_array)
                        .ok_or_else(|| "Missing 'steps' array".to_string())?;
                    let atomic = args.get("atomic").and_then(Value::as_bool).unwrap_or(false);
                    let out = execute_steps(&binding, steps, atomic)?;
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_visual_diff" | "aimp_visual_diff" => resolve_doc().and_then(|binding| {
                    // Nested captures and batch execution inherit this thread's operation.
                    let op = {
                        let host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                        worker::Operation::begin(&host.uncertain_docs, "neuralchroma_visual_diff").map_err(host_error)?
                    };
                    let steps = args
                        .get("steps")
                        .and_then(Value::as_array)
                        .ok_or_else(|| "Missing 'steps' array".to_string())?;
                    let (bw, bh, before_rgba) = binding.capture(worker, &work_dir)?;
                    op.check_active()?;
                    let exec_out = execute_steps(&binding, steps, false)?;
                    op.check_active()?;
                    let (aw, ah, after_rgba) = binding.capture(worker, &work_dir)?;
                    if (bw, bh) != (aw, ah) {
                        return op.finish(vec![json!({
                            "type": "text",
                            "text": json!({ "resized": true, "before": [bw, bh], "after": [aw, ah], "execution": exec_out }).to_string()
                        })]);
                    }
                    let (pct, delta, bbox, diff_png) = agent_server::compute_visual_diff(&|| op.check_active(), bw, bh, &before_rgba, &after_rgba)?;
                    let b64 = agent_server::encode_base64_str(&diff_png);
                    op.finish(vec![
                        json!({ "type": "image", "mimeType": "image/png", "data": b64 }),
                        json!({ "type": "text", "text": json!({
                            "changedPercent": (pct * 100.0).round() / 100.0,
                            "meanPixelDelta": (delta * 100.0).round() / 100.0,
                            "changedBounds": bbox,
                            "executed": exec_out.get("executed")
                        }).to_string() }),
                    ])
                }),
                "neuralchroma_list_commands" | "aimp_list_commands" => {
                    let res = session_request("session.commands", json!({}));
                    res.map(|(_, mut env)| {
                        crate::mcp_catalog::annotate_list(&mut env["data"], args["batchOnly"] == true);
                        vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&env["data"]).unwrap_or_default() })]
                    })
                }
                "neuralchroma_vision_action" | "aimp_vision_action" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let action = args.get("action").and_then(Value::as_str).ok_or("Missing action")?;
                    let scale = args.get("scale").and_then(Value::as_f64).map(|v| v as f32);
                    let inv = args.get("invertMask").and_then(Value::as_bool);
                    let env = run_vision_action_impl(worker, &work_dir, &binding.document, binding.incarnation, &binding.worker_session, &lid, action, scale, None, inv)?;
                    check_mcp_response(worker, &binding, &env, emit_event)?;
                    agent.record_undo(mcp_session, &env);
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: binding.document.clone(),
                        actor: "local-vision".into(),
                        action: format!("vision.{action}"),
                        detail: format!("External agent triggered {action}"),
                        layer_id: Some(lid.clone()),
                    });
                    if let Some(snap2) = env.pointer("/data/snapshot") {
                        emit_edit(snap2, &env);
                    }
                    let base = vec![json!({ "type": "text", "text": json!({ "ok": env.get("ok"), "layerId": lid, "action": action }).to_string() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_semantic_mask" | "aimp_semantic_mask" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let box_arr = args.get("box").and_then(Value::as_array).ok_or("Missing box [x,y,w,h]")?;
                    if box_arr.len() != 4 {
                        return Err("box must be [x, y, width, height] in 0..1 normalized coords".into());
                    }
                    let b = [
                        box_arr[0].as_f64().unwrap_or(0.0) as f32,
                        box_arr[1].as_f64().unwrap_or(0.0) as f32,
                        box_arr[2].as_f64().unwrap_or(1.0) as f32,
                        box_arr[3].as_f64().unwrap_or(1.0) as f32,
                    ];
                    let feather = args.get("feather").and_then(Value::as_f64).unwrap_or(2.0) as f32;
                    let env = run_semantic_mask_impl(
                        worker, &work_dir, &binding.document, binding.incarnation, &binding.worker_session,
                        Some(snapshot_revision(&snap)?), &lid, b, feather,
                    )?;
                    check_mcp_response(worker, &binding, &env, emit_event)?;
                    agent.record_undo(mcp_session, &env);
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: binding.document.clone(),
                        actor: "external-agent".into(),
                        action: "neuralchroma_semantic_mask".into(),
                        detail: format!("Box [{:.2},{:.2},{:.2},{:.2}]", b[0], b[1], b[2], b[3]),
                        layer_id: Some(lid.clone()),
                    });
                    if let Some(snap2) = env.pointer("/data/snapshot") {
                        emit_edit(snap2, &env);
                    }
                    let base = vec![json!({ "type": "text", "text": json!({ "ok": env.get("ok"), "layerId": lid, "box": b }).to_string() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_provenance_report" | "aimp_provenance_report" => provenance().map(|log| {
                    vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&log).unwrap_or_default() })]
                }),
                other if other.starts_with("skill_") => {
                    let sid = other.trim_start_matches("skill_");
                    let skills = agent.list_skills();
                    skills
                        .into_iter()
                        .find(|s| s.id == sid)
                        .ok_or_else(|| format!("Skill '{sid}' not found"))
                        .and_then(|found| {
                            resolve_doc().and_then(|binding| {
                                let step_vals: Vec<Value> = found
                                    .steps
                                    .iter()
                                    .map(|st| {
                                        json!({
                                            "command": st.command,
                                            "arguments": st.arguments,
                                            "label": st.label.clone().unwrap_or_else(|| st.command.clone())
                                        })
                                    })
                                    .collect();
                                let out = execute_steps(&binding, &step_vals, false)?;
                                let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })];
                                Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                            })
                        })
                }
                _ => {
                    let known: Vec<String> = agent_server::build_mcp_tools_list(&agent.list_skills())
                        .iter()
                        .filter_map(|t| t.get("name").and_then(Value::as_str).map(String::from))
                        .collect();
                    let refs: Vec<&str> = known.iter().map(String::as_str).collect();
                    let hint = agent_server::suggest_closest_match(tool_name, &refs)
                        .map(|s| format!(" Did you mean '{s}'?"))
                        .unwrap_or_default();
                    Err(format!("Unknown NeuralChroma MCP tool '{tool_name}'.{hint}"))
                }
            };

            match tool_res {
                Ok(content) => {
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "content": content, "isError": false } })
                }
                Err(msg) => json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "content": [{ "type": "text", "text": mcp_error(msg) }], "isError": true
                } }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method '{rpc_method}' not found") }
        }),
    };

    (200, "application/json".into(), result_json.to_string())
}
