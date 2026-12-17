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

test("sidebar attaches Interview Prep, Simulate, Full Window and Clear controls and Clear calls DELETE /ai/history/{slug}", async () => {
    const { byId, actionsBar, sidebarHeader, fetchCalls } = loadSidebarSandbox({ slug: "python-functions" });
    assert.ok(actionsBar.children.some(node => node.id === "chip-interview-prep"));
    assert.ok(actionsBar.children.some(node => node.id === "chip-simulate"));
    const fullWinBtn = sidebarHeader.children.find(node => node.id === "ai-fullwindow-btn");
    assert.ok(fullWinBtn);
    assert.equal(fullWinBtn.href, "/mentor?topic=python-functions");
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

test("SimulationStudio generates accurate step sequences for all 5 educational models", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "frontend", "js", "simulations.js"), "utf8");
    const ctx = { console, window: {} };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    const studio = ctx.window.SimulationStudio;
    assert.ok(studio);

    const sortSteps = studio.buildSortingSteps("quick_sort", [9, 2, 7, 1, 5]);
    assert.ok(sortSteps.length >= 3);
    assert.deepEqual(Array.from(sortSteps[sortSteps.length - 1].arr), [1, 2, 5, 7, 9]);

    const searchSteps = studio.buildSearchingSteps("binary_search", [2, 5, 8, 12, 16, 23], 16);
    assert.deepEqual(Array.from(searchSteps[searchSteps.length - 1].found), [4]);

    const recSteps = studio.buildRecursionSteps("factorial", 4);
    assert.ok(recSteps.some(step => step.frames.some(f => f.status === "base" && f.result === "1")));

    const bstSteps = studio.buildDSSteps("bst", [40, 20, 60, 10]);
    assert.equal(bstSteps[bstSteps.length - 1].tree.val, 40);
    assert.equal(bstSteps[bstSteps.length - 1].tree.left.left.val, 10);

    const bfsSteps = studio.buildGraphSteps("bfs");
    assert.deepEqual(Array.from(bfsSteps[bfsSteps.length - 1].order), [0, 1, 2, 3, 4, 5, 6]);
});

test("playground falls back smoothly to BrowserCodeRunner when remote execution returns 503", async () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "frontend", "js", "playground.js"), "utf8");
    const byId = {
        "playground-editor": makeElement("playground-editor"),
        "playground-lang-select": makeElement("playground-lang-select"),
        "playground-theme-select": makeElement("playground-theme-select"),
        "playground-reset-btn": makeElement("playground-reset-btn"),
        "playground-clear-btn": makeElement("playground-clear-btn"),
        "add-testcase-btn": makeElement("add-testcase-btn"),
        "playground-run-btn": makeElement("playground-run-btn"),
        "playground-status": makeElement("playground-status"),
        "playground-console": makeElement("playground-console"),
        "results-body": makeElement("results-body"),
        "testcase-list": makeElement("testcase-list"),
        "user-name": makeElement("user-name"),
        "user-exp-badge": makeElement("user-exp-badge"),
    };
    byId["playground-theme-select"].value = "midnight";
    const docListeners = {};
    const activityCalls = [];
    let runnerInvoked = false;
    const ctx = {
        console,
        sessionStorage: { getItem: () => null, removeItem() {} },
        getUser: () => ({ name: "Tester", profile: { experience_level: "fresher" } }),
        trackActivity: (kind, delta) => activityCalls.push({ kind, delta }),
        window: {
            BrowserCodeRunner: {
                supports: lang => lang === "python" || lang === "javascript",
                run: async (lang, code, cases) => {
                    runnerInvoked = true;
                    return {
                        overall_passed: true,
                        runtime: "browser-python",
                        results: cases.map((c, idx) => ({
                            input: c.input,
                            expected: c.expected_output,
                            actual: c.expected_output,
                            stderr: "",
                            passed: true,
                            test_case_index: idx,
                        })),
                    };
                },
            },
        },
        document: {
            getElementById: id => byId[id] || null,
            createElement: tag => makeElement(tag),
            addEventListener: (evt, fn) => { (docListeners[evt] = docListeners[evt] || []).push(fn); },
        },
        authFetch: async () => ({
            ok: false,
            status: 503,
            json: async () => ({ detail: "Remote execution is not configured" }),
        }),
    };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    await Promise.all((docListeners.DOMContentLoaded || []).map(fn => fn()));
    await ctx.runAllTests();

    assert.equal(runnerInvoked, true);
    assert.ok(byId["playground-status"].textContent.includes("All tests passed"));
    assert.ok(byId["playground-status"].textContent.includes("browser Python 3 sandbox"));
    assert.equal(byId["results-body"].children.length, 2);
    assert.equal(activityCalls.length, 1);
});

test("SimulationStudio.createTraceDebugger renders Python step debugger safely", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "frontend", "js", "simulations.js"), "utf8");
    const makeNode = (tag = "div") => {
        const node = makeElement(tag);
        node.style = {};
        node.min = "";
        node.max = "";
        node.type = "";
        node.classList.toggle = (cls, force) => {
            if (force === undefined) force = !node.classList.contains(cls);
            if (force) node.classList.add(cls);
            else node.classList.remove(cls);
        };
        node.append = (...nodes) => nodes.forEach(n => node.appendChild(n));
        return node;
    };
    const container = makeNode("div");
    const ctx = {
        console,
        setInterval,
        clearInterval,
        window: {},
        document: {
            createElement: tag => makeNode(tag),
            createElementNS: () => makeNode("svg"),
        },
    };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    ctx.window.SimulationStudio.createTraceDebugger(container, {
        sourceCode: "x = 1\ny = x + 2\nprint(y)",
        stdout: "3\n",
        stderr: "",
        truncated: false,
        steps: [
            { line: 1, event: "line", func: "<module>", depth: 0, locals: {}, stdout: "" },
            { line: 2, event: "line", func: "<module>", depth: 0, locals: { x: "1" }, stdout: "" },
            { line: 3, event: "line", func: "<module>", depth: 0, locals: { x: "1", y: "3" }, stdout: "3\n" },
        ],
    });
    assert.equal(container.children.length, 1);
    const card = container.children[0];
    assert.equal(card.className, "sim-trace-card");
    const controls = card.children[1];
    assert.equal(controls.children.length, 6);
    assert.ok(controls.children[5].textContent.includes("Step 1 / 3"));
});
