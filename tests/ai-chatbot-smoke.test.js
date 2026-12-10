const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function makeElement(id = "") {
    const el = {
        id,
        value: "",
        disabled: false,
        textContent: "",
        innerHTML: "",
        title: "",
        className: "",
        children: [],
        listeners: {},
        classList: {
            set: new Set(),
            add(...cls) { cls.forEach(c => this.set.add(c)); },
            remove(...cls) { cls.forEach(c => this.set.delete(c)); },
            contains(c) { return this.set.has(c); },
        },
        addEventListener(evt, fn) {
            (this.listeners[evt] = this.listeners[evt] || []).push(fn);
        },
        dispatchEvent(evt) {
            const handlers = this.listeners[evt.type] || [];
            return Promise.all(handlers.map(fn => fn(evt)));
        },
        setAttribute() {},
        getAttribute() { return ""; },
        appendChild(child) { this.children.push(child); return child; },
        replaceChildren(...nodes) { this.children = nodes; },
        scrollIntoView() {},
    };
    return el;
}

function loadSidebarSandbox({ slug = "python-functions", deleteOk = true } = {}) {
    const src = fs.readFileSync(path.join(__dirname, "..", "frontend", "js", "ai-sidebar.js"), "utf8");
    const formParent = makeElement("form-parent");
    const chatForm = makeElement("ai-chat-form");
    chatForm.parentElement = formParent;
    const byId = {
        "ai-chat-form": chatForm,
        "chat-input": makeElement("chat-input"),
        "chat-send-btn": makeElement("chat-send-btn"),
        "ai-chat-logs": makeElement("ai-chat-logs"),
        "chip-explain-simply": makeElement("chip-explain-simply"),
        "chip-deep-dive": makeElement("chip-deep-dive"),
        "chip-quiz": makeElement("chip-quiz"),
        "chip-debug-code": makeElement("chip-debug-code"),
    };
    const actionsBar = makeElement("actions-bar");
    const sidebarHeader = makeElement("sidebar-header");
    const docListeners = {};
    const fetchCalls = [];

    const context = {
        console,
        URLSearchParams,
        encodeURIComponent,
        decodeURIComponent,
        TextDecoder,
        AbortController,
        setTimeout,
        clearTimeout,
        currentTopicSlug: slug,
        window: {
            location: { pathname: `/topic/${slug}`, search: "" },
            addEventListener() {},
        },
        document: {
            readyState: "loading",
            getElementById(id) { return byId[id] || null; },
            querySelector(sel) {
                if (sel === ".ai-actions-bar") return actionsBar;
                if (sel === ".ai-sidebar-header") return sidebarHeader;
                return null;
            },
            querySelectorAll() {
                return [
                    byId["chat-send-btn"],
                    byId["chip-explain-simply"],
                    byId["chip-deep-dive"],
                    byId["chip-quiz"],
                    byId["chip-debug-code"],
                ];
            },
            createElement(tag) {
                const node = makeElement("");
                node.tagName = tag.toUpperCase();
                return node;
            },
            addEventListener(evt, fn) {
                (docListeners[evt] = docListeners[evt] || []).push(fn);
            },
        },
        authFetch: async (url, opts = {}) => {
            fetchCalls.push({ url, opts });
            if (url.startsWith("/ai/history/") && opts.method === "DELETE") {
                return {
                    ok: deleteOk,
                    status: deleteOk ? 200 : 500,
                    json: async () => ({ cleared: deleteOk, deleted_count: deleteOk ? 1 : 0 }),
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({ messages: [] }),
            };
        },
    };
    vm.createContext(context);
    vm.runInContext(src, context);
    (docListeners.DOMContentLoaded || []).forEach(fn => fn());

    // Register dynamically injected buttons into lookup map for click tests.
    for (const child of actionsBar.children) {
        if (child.id) byId[child.id] = child;
    }
    for (const child of sidebarHeader.children) {
        if (child.id) byId[child.id] = child;
    }
    return { context, byId, actionsBar, sidebarHeader, fetchCalls };
}

test("safeAIError permits safety_blocked without retrying and strips unknown errors", () => {
    const { context } = loadSidebarSandbox();
    const blocked = context.safeAIError({
        error: {
            code: "safety_blocked",
            message: "I keep our study space respectful.",
            retryable: false,
        },
    });
    assert.equal(blocked.code, "safety_blocked");
    assert.equal(blocked.retryable, false);
    assert.equal(blocked.message, "I keep our study space respectful.");

    const untrusted = context.safeAIError({ error: { code: "internal_debug", message: "<img src=x>" } });
    assert.equal(untrusted.retryable, true);
    assert.ok(!untrusted.message.includes("<img"));
});

test("formatTutorText escapes HTML, protects Python code comments from heading rules, and renders headings/bullets", () => {
    const { context } = loadSidebarSandbox();
    const input = [
        "### Core Idea",
        "- Uses `len(items)` safely <script>alert(1)</script>",
        "```python",
        "# Keep comment intact",
        "def f(): return 1",
        "```",
        "Line one",
        "Line two",
    ].join("\n");
    const html = context.formatTutorText(input);
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(html.includes('<div class="ai-subhead">Core Idea</div>'));
    assert.ok(html.includes('<div class="ai-bullet">&bull; Uses <code>len(items)</code>'));
    assert.ok(html.includes("<pre><code># Keep comment intact\ndef f(): return 1</code></pre>"));
    assert.ok(html.includes("Line one<br>Line two"));
});

test("sidebar attaches Interview Prep and Clear controls and Clear calls DELETE /ai/history/{slug}", async () => {
    const { byId, actionsBar, sidebarHeader, fetchCalls } = loadSidebarSandbox({ slug: "python-functions" });
    assert.ok(actionsBar.children.some(node => node.id === "chip-interview-prep"));
    const clearBtn = sidebarHeader.children.find(node => node.id === "ai-clear-btn");
    assert.ok(clearBtn);

    byId["ai-chat-logs"].appendChild(makeElement("old-msg"));
    await clearBtn.dispatchEvent({ type: "click" });

    const delCall = fetchCalls.find(call => call.opts?.method === "DELETE");
    assert.ok(delCall);
    assert.equal(delCall.url, "/ai/history/python-functions");
    assert.equal(byId["ai-chat-logs"].children.length, 1);
    assert.ok(byId["ai-chat-logs"].children[0].innerHTML.includes("Chat cleared."));
});
