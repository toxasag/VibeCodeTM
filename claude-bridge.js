#!/usr/bin/env node
/**
 * VibeCodeTM Claude-to-OpenAI Bridge (Production)
 * Seamless translation between Anthropic Messages API (Claude Code)
 * and OpenAI Chat Completions API (Noirlight Pro / OpenAI Compatible Providers).
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const { compactOldToolResults, getCompactionConfig } = require("./vtm-bridge-guards.js");

const PORT = parseInt(process.env.BRIDGE_PORT || "4835", 10);
const CC_SWITCH_FILE = "/home/vibecodetm/.claude/cc-switch.json";

function normalizeBaseEndpoint(raw) {
  return String(raw || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1$/i, "");
}

function getCcConfig() {
  let cfg = {
    endpoint: normalizeBaseEndpoint(process.env.BRIDGE_TARGET || "https://api.noirlight.pro"),
    apiKey: process.env.ANTHROPIC_API_KEY || "",
    models: {
      opus: "qwen-max",
      sonnet: "deepseek-v4.1-flash-1214-direct",
      haiku: "deepseek-v4.1-flash-1017",
      fable: "glm-5.3"
    }
  };
  try {
    if (fs.existsSync(CC_SWITCH_FILE)) {
      const data = JSON.parse(fs.readFileSync(CC_SWITCH_FILE, "utf8"));
      if (data.endpoint) cfg.endpoint = normalizeBaseEndpoint(data.endpoint);
      if (data.apiKey) cfg.apiKey = data.apiKey.trim();
      if (data.models) cfg.models = { ...cfg.models, ...data.models };
    }
  } catch (e) {
    console.error("[Bridge] Failed to read cc-switch.json:", e.message);
  }
  return cfg;
}

function resolveModel(reqModel, cfg) {
  if (!reqModel) return cfg.models.sonnet || "deepseek-v4.1-flash-1214-direct";
  const m = reqModel.toLowerCase();
  if (m.includes("opus")) return cfg.models.opus || "qwen-max";
  if (m.includes("sonnet")) return cfg.models.sonnet || "deepseek-v4.1-flash-1214-direct";
  if (m.includes("haiku")) return cfg.models.haiku || "deepseek-v4.1-flash-1017";
  if (m.includes("fable")) return cfg.models.fable || "glm-5.3";
  return reqModel;
}

function anthropicToOpenAi(body, cfg) {
  const openAiMessages = [];

  // 1. System prompt
  if (body.system) {
    let sysText = "";
    if (typeof body.system === "string") {
      sysText = body.system;
    } else if (Array.isArray(body.system)) {
      sysText = body.system.map(s => typeof s === "string" ? s : s.text || "").filter(Boolean).join("\n\n");
    }
    if (sysText) {
      openAiMessages.push({ role: "system", content: sysText });
    }
  }

  // 2. Messages
  for (const m of (body.messages || [])) {
    if (typeof m.content === "string") {
      openAiMessages.push({ role: m.role, content: m.content });
      continue;
    }

    if (Array.isArray(m.content)) {
      let textParts = [];
      let toolCalls = [];

      for (const block of m.content) {
        if (!block) continue;
        if (block.type === "text") {
          textParts.push(block.text || "");
        } else if (block.type === "tool_use") {
          toolCalls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: typeof block.input === "string" ? block.input : JSON.stringify(block.input || {})
            }
          });
        } else if (block.type === "tool_result") {
          let resContent = "";
          if (typeof block.content === "string") {
            resContent = block.content;
          } else if (Array.isArray(block.content)) {
            resContent = block.content.map(c => c.text || JSON.stringify(c)).join("\n");
          } else {
            resContent = JSON.stringify(block.content || "");
          }
          openAiMessages.push({
            role: "tool",
            tool_call_id: block.tool_use_id,
            content: resContent
          });
        }
      }

      if (textParts.length > 0 || toolCalls.length > 0) {
        const msg = { role: m.role, content: textParts.join("\n") || null };
        if (toolCalls.length > 0) msg.tool_calls = toolCalls;
        openAiMessages.push(msg);
      }
    }
  }

  // 3. Tools
  const openAiTools = (body.tools || []).map(t => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description || "",
      parameters: t.input_schema || { type: "object", properties: {} }
    }
  }));

  const compacted = compactOldToolResults(openAiMessages);
  if (compacted.compactedCount > 0) {
    console.log(`[Bridge] Compacted ${compacted.compactedCount} old tool_result(s), saved ~${Math.round(compacted.savedChars / 1024)} KB`);
  }

  const targetModel = resolveModel(body.model, cfg);
  const payload = {
    model: targetModel,
    messages: compacted.messages,
    stream: Boolean(body.stream)
  };
  if (openAiTools.length > 0) payload.tools = openAiTools;
  if (body.max_tokens) payload.max_tokens = Math.min(body.max_tokens, 16384);

  return { payload, targetModel };
}

const server = http.createServer((req, res) => {
  if (req.method === "HEAD") {
    res.writeHead(200);
    return res.end();
  }

  if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
    const cfg = getCcConfig();
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, bridge: "active", endpoint: cfg.endpoint, models: cfg.models, compaction: getCompactionConfig() }));
  }

  if (req.method === "POST" && req.url.includes("/messages/count_tokens")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ input_tokens: 100 }));
  }

  if (req.method === "POST" && (req.url.startsWith("/v1/messages") || req.url.startsWith("/messages"))) {
    let bodyData = "";
    req.on("data", chunk => bodyData += chunk);
    req.on("end", async () => {
      try {
        const anthropicBody = JSON.parse(bodyData || "{}");
        const cfg = getCcConfig();
        const apiKey = req.headers["x-api-key"] || (req.headers["authorization"] || "").replace(/^Bearer\s+/i, "") || cfg.apiKey;
        const { payload: openAiPayload, targetModel } = anthropicToOpenAi(anthropicBody, cfg);

        const targetUrl = `${cfg.endpoint}/v1/chat/completions`;

        const resp = await fetch(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`,
            "User-Agent": "Claude-Code-Bridge/2.0"
          },
          body: JSON.stringify(openAiPayload)
        });

        if (!resp.ok) {
          const errText = await resp.text();
          console.error(`[Bridge] Upstream error HTTP ${resp.status} on ${targetUrl}:`, errText);
          res.writeHead(resp.status, { "Content-Type": "application/json" });
          return res.end(errText);
        }

        // Non-streaming response
        if (!openAiPayload.stream) {
          const data = await resp.json();
          const choice = (data.choices && data.choices[0]) || {};
          const msg = choice.message || {};
          const content = [];

          if (msg.content) {
            content.push({ type: "text", text: msg.content });
          }
          if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
            for (const tc of msg.tool_calls) {
              let parsedInput = {};
              try { parsedInput = JSON.parse(tc.function.arguments); } catch(e) {}
              content.push({
                type: "tool_use",
                id: tc.id || `call_${Date.now()}`,
                name: tc.function.name,
                input: parsedInput
              });
            }
          }

          let stopReason = "end_turn";
          if (choice.finish_reason === "tool_calls") stopReason = "tool_use";
          else if (choice.finish_reason === "length") stopReason = "max_tokens";

          const anthropicResp = {
            id: data.id ? `msg_${data.id}` : `msg_${Date.now()}`,
            type: "message",
            role: "assistant",
            model: anthropicBody.model || targetModel,
            content: content.length > 0 ? content : [{ type: "text", text: "" }],
            stop_reason: stopReason,
            usage: {
              input_tokens: (data.usage && data.usage.prompt_tokens) || 10,
              output_tokens: (data.usage && data.usage.completion_tokens) || 10
            }
          };

          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify(anthropicResp));
        }

        // Streaming response (SSE)
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive"
        });

        const msgId = `msg_${Date.now()}`;
        res.write(`event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: msgId,
            type: "message",
            role: "assistant",
            model: anthropicBody.model || targetModel,
            content: [],
            stop_reason: null,
            usage: { input_tokens: 10, output_tokens: 0 }
          }
        })}\n\n`);

        res.write(`event: content_block_start\ndata: ${JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" }
        })}\n\n`);

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let totalOutTokens = 0;
        let toolCallAccum = null;
        let contentBlockIndex = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop();

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith("data:")) continue;
            const dataStr = trimmed.slice(5).trim();
            if (dataStr === "[DONE]") continue;

            try {
              const chunk = JSON.parse(dataStr);
              const choice = (chunk.choices && chunk.choices[0]) || null;
              if (!choice || !choice.delta) continue;

              const delta = choice.delta;
              if (delta.content) {
                totalOutTokens++;
                res.write(`event: content_block_delta\ndata: ${JSON.stringify({
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: delta.content }
                })}\n\n`);
              }

              if (delta.tool_calls && Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  if (tc.function && tc.function.name) {
                    contentBlockIndex++;
                    toolCallAccum = { id: tc.id || `call_${Date.now()}`, name: tc.function.name, args: "" };
                    res.write(`event: content_block_start\ndata: ${JSON.stringify({
                      type: "content_block_start",
                      index: contentBlockIndex,
                      content_block: { type: "tool_use", id: toolCallAccum.id, name: toolCallAccum.name }
                    })}\n\n`);
                  }
                  if (tc.function && tc.function.arguments && toolCallAccum) {
                    toolCallAccum.args += tc.function.arguments;
                    res.write(`event: content_block_delta\ndata: ${JSON.stringify({
                      type: "content_block_delta",
                      index: contentBlockIndex,
                      delta: { type: "input_json_delta", partial_json: tc.function.arguments }
                    })}\n\n`);
                  }
                }
              }
            } catch (e) {}
          }
        }

        res.write(`event: content_block_stop\ndata: ${JSON.stringify({
          type: "content_block_stop",
          index: 0
        })}\n\n`);

        res.write(`event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: toolCallAccum ? "tool_use" : "end_turn" },
          usage: { output_tokens: Math.max(totalOutTokens, 5) }
        })}\n\n`);

        res.write(`event: message_stop\ndata: ${JSON.stringify({
          type: "message_stop"
        })}\n\n`);

        res.end();
      } catch (err) {
        console.error("[Bridge] Request error:", err);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[Bridge] Production Claude-to-OpenAI Bridge listening on 127.0.0.1:${PORT}`);
});
