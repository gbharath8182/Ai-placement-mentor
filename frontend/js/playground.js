let currentLang = "python";
let editorControl = null;
let sandboxCaps = null;

function providerLabel(provider) {
    if (provider === "piston") return "Piston";
    if (provider === "judge0") return "Judge0";
    return "Remote";
}

function statusForLanguage(lang) {
    if (sandboxCaps?.remote_configured) {
        return `Ready · Remote ${providerLabel(sandboxCaps.provider)} sandbox`;
    }
    if (lang === "python" || lang === "javascript") {
        return lang === "python" ? "Ready · Browser Python 3 sandbox" : "Ready · Browser JS sandbox";
    }
    return "Remote sandbox not configured · Use Python 3 or JavaScript in browser";
}

function syncTraceButton() {
    const traceBtn = document.getElementById("playground-trace-btn");
    const traceStage = document.getElementById("playground-trace-stage");
    const isPython = currentLang === "python";
    if (traceBtn) {
        traceBtn.hidden = !isPython;
        traceBtn.classList.toggle("hidden", !isPython);
    }
    if (!isPython && traceStage) {
        traceStage.classList.add("hidden");
        traceStage.replaceChildren();
    }
}

function syncSandboxSubtitle() {
    const subtitle = document.getElementById("playground-subtitle");
    if (!subtitle) return;
    if (sandboxCaps?.remote_configured) {
        subtitle.textContent = `Run and test Python 3, JavaScript, C++, C, and Java on the connected ${providerLabel(sandboxCaps.provider)} sandbox.`;
    } else {
        subtitle.textContent = "Python 3 and JavaScript run directly in your browser sandbox. Connect a Piston or Judge0 sandbox for C++, C, Java, and server-verified grading.";
    }
}

async function loadSandboxCapabilities() {
    try {
        const res = await fetch("/practice/capabilities", { cache: "no-store" });
        if (!res.ok) return;
        sandboxCaps = await res.json();
        syncSandboxSubtitle();
        setStatus(statusForLanguage(currentLang));
    } catch { }
}
const templates = {
    python: 'name = input().strip() or "Placement Mentor"\nprint(f"Hello, {name}!")\n',
    javascript: 'const name = prompt().trim() || "Placement Mentor";\nconsole.log(`Hello, ${name}!`);\n',
    cpp: '#include <iostream>\n#include <string>\nusing namespace std;\n\nint main() {\n    string name;\n    getline(cin, name);\n    if (name.empty()) name = "Placement Mentor";\n    cout << "Hello, " << name << "!" << endl;\n    return 0;\n}\n',
    c: '#include <stdio.h>\n#include <string.h>\n\nint main(void) {\n    char name[256] = "";\n    if (fgets(name, sizeof(name), stdin)) {\n        name[strcspn(name, "\\r\\n")] = 0;\n    }\n    if (strlen(name) == 0) {\n        printf("Hello, Placement Mentor!\\n");\n    } else {\n        printf("Hello, %s!\\n", name);\n    }\n    return 0;\n}\n',
    java: 'import java.util.Scanner;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        String name = sc.hasNextLine() ? sc.nextLine().trim() : "";\n        if (name.isEmpty()) name = "Placement Mentor";\n        System.out.println("Hello, " + name + "!");\n    }\n}\n'
};
const cachedCode = { ...templates };
let testCases = [{ input: "Asha", expected_output: "Hello, Asha!" }, { input: "", expected_output: "Hello, Placement Mentor!" }];

function consumePreloadSnippet() {
    try {
        const raw = sessionStorage.getItem("mentor_playground_preload");
        if (!raw) return;
        sessionStorage.removeItem("mentor_playground_preload");
        const payload = JSON.parse(raw);
        if (payload && typeof payload.code === "string" && templates[payload.language]) {
            currentLang = payload.language;
            cachedCode[currentLang] = payload.code;
            if (typeof payload.expected_output === "string") {
                testCases = [{ input: "", expected_output: payload.expected_output }];
            }
        }
    } catch { }
}

document.addEventListener("DOMContentLoaded", () => {
    consumePreloadSnippet();
    const user = getUser();
    if (user) {
        document.getElementById("user-name").textContent = user.name;
        document.getElementById("user-exp-badge").textContent = user.profile?.experience_level || "fresher";
    }
    const editor = document.getElementById("playground-editor");
    const language = document.getElementById("playground-lang-select");
    const theme = document.getElementById("playground-theme-select");
    language.value = currentLang;
    editor.value = cachedCode[currentLang];
    setStatus(statusForLanguage(currentLang));
    syncTraceButton();
    loadSandboxCapabilities();
    renderTestCases();
    applyEditorTheme(theme.value);
    if (typeof window.enhanceCodeEditor === "function") {
        editorControl = window.enhanceCodeEditor(editor, { onRun: runAllTests });
    }
    language.addEventListener("change", event => {
        cachedCode[currentLang] = editor.value;
        currentLang = event.target.value;
        editor.value = cachedCode[currentLang] ?? templates[currentLang] ?? "";
        editorControl?.refresh();
        syncTraceButton();
        setStatus(statusForLanguage(currentLang));
    });
    theme.addEventListener("change", event => applyEditorTheme(event.target.value));
    document.getElementById("playground-reset-btn").addEventListener("click", async () => {
        const confirmed = typeof window.workspaceConfirm === "function"
            ? await window.workspaceConfirm({
                title: `Reset ${currentLang} code?`,
                message: `Restore the default ${currentLang} starter template and discard unsaved edits?`,
                confirmLabel: "Reset code",
            })
            : true;
        if (confirmed) {
            editor.value = templates[currentLang] ?? "";
            editorControl?.refresh();
            setStatus("Starter code restored.");
        }
    });
    document.getElementById("playground-clear-btn").addEventListener("click", () => {
        document.getElementById("playground-console").textContent = "Console cleared.";
        document.getElementById("results-body").replaceChildren();
    });
    document.getElementById("add-testcase-btn").addEventListener("click", () => {
        if (testCases.length >= 20) { setStatus("A run supports up to 20 test cases."); return; }
        testCases.push({ input: "", expected_output: "" });
        renderTestCases();
    });
    document.getElementById("playground-run-btn").addEventListener("click", runAllTests);
    document.getElementById("playground-trace-btn")?.addEventListener("click", tracePlaygroundPython);
});

function renderTestCases() {
    const container = document.getElementById("testcase-list");
    container.replaceChildren();
    testCases.forEach((testCase, index) => {
        const row = document.createElement("div");
        row.className = "testcase-row";
        [["input", "Input"], ["expected_output", "Expected output"]].forEach(([field, title]) => {
            const label = document.createElement("label");
            label.textContent = title;
            const textarea = document.createElement("textarea");
            textarea.value = testCase[field];
            textarea.maxLength = 16384;
            textarea.addEventListener("input", () => { testCases[index][field] = textarea.value; });
            label.appendChild(textarea);
            row.appendChild(label);
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "btn-secondary testcase-remove";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove test case ${index + 1}`);
        remove.disabled = testCases.length === 1;
        remove.addEventListener("click", () => { testCases.splice(index, 1); renderTestCases(); });
        row.appendChild(remove);
        container.appendChild(row);
    });
}

async function runAllTests() {
    const button = document.getElementById("playground-run-btn");
    if (button.disabled) return;
    button.disabled = true;
    const code = document.getElementById("playground-editor").value;
    setStatus("Running tests…");
    document.getElementById("playground-console").textContent = "";
    try {
        let payload = null;
        let usedBrowserSandbox = false;
        let usedProvider = null;
        if (sandboxCaps?.remote_configured === false) {
            if (window.BrowserCodeRunner?.supports(currentLang)) {
                usedBrowserSandbox = true;
                payload = await window.BrowserCodeRunner.run(currentLang, code, testCases, setStatus);
            } else {
                throw new Error("C++/C/Java require a configured remote Piston or Judge0 sandbox. Switch to Python 3 or JavaScript to run directly in your browser.");
            }
        } else {
            const response = await authFetch("/practice/run", { method: "POST", body: { language: currentLang, code, test_cases: testCases } });
            if (response.ok) {
                payload = await response.json();
                usedProvider = payload.provider || sandboxCaps?.provider || null;
            } else {
                const errPayload = await response.json().catch(() => ({}));
                if (response.status === 503 && window.BrowserCodeRunner?.supports(currentLang)) {
                    usedBrowserSandbox = true;
                    payload = await window.BrowserCodeRunner.run(currentLang, code, testCases, setStatus);
                } else if (response.status === 503) {
                    throw new Error("C++/C/Java require a configured remote Piston or Judge0 sandbox. Switch to Python 3 or JavaScript to run directly in your browser.");
                } else {
                    throw new Error(typeof errPayload.detail === "string" ? errPayload.detail : "Execution is unavailable. Please retry.");
                }
            }
        }
        renderResults(payload.results);
        document.getElementById("playground-console").textContent = payload.results.map((result, index) => {
            const detail = result.actual && result.stderr ? `${result.actual}\n${result.stderr}` : (result.actual || result.stderr || "[no output]");
            return `Case ${index + 1}: ${detail}`;
        }).join("\n\n");
        const suffix = usedBrowserSandbox
            ? ` · browser ${currentLang === "python" ? "Python 3" : "JS"} sandbox`
            : ` · ${providerLabel(usedProvider)} sandbox`;
        setStatus((payload.results.every(result => result.passed) ? "All tests passed" : "Review failed cases") + suffix);
        trackActivity("playground", 1);
    } catch (error) { setStatus(error.message); }
    finally { button.disabled = false; }
}

function renderResults(results) {
    const table = document.getElementById("results-body");
    table.replaceChildren();
    results.forEach((result, index) => {
        const row = document.createElement("tr");
        [`#${index + 1}`, result.passed ? "Passed" : "Failed", result.expected, result.actual || result.stderr || "[no output]"].forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        });
        table.appendChild(row);
    });
}

function applyEditorTheme(theme) {
    document.getElementById("playground-editor").className = `editor-textarea editor-theme-${theme}`;
}

function setStatus(text) {
    document.getElementById("playground-status").textContent = text;
}

async function tracePlaygroundPython() {
    const btn = document.getElementById("playground-trace-btn");
    const stage = document.getElementById("playground-trace-stage");
    if (!btn || !stage || btn.disabled) return;
    if (currentLang !== "python") {
        setStatus("Step-by-step live tracing currently supports Python 3 via Pyodide.");
        return;
    }
    if (!window.BrowserCodeRunner?.tracePython || !window.SimulationStudio?.createTraceDebugger) {
        setStatus("Python live step tracer is unavailable in this environment.");
        return;
    }
    btn.disabled = true;
    const sourceCode = document.getElementById("playground-editor").value;
    try {
        const result = await window.BrowserCodeRunner.tracePython(sourceCode, testCases[0]?.input || "", setStatus);
        stage.classList.remove("hidden");
        window.SimulationStudio.createTraceDebugger(stage, { ...result, sourceCode });
        setStatus(`Captured ${result.steps?.length || 0} Python execution steps.`);
    } catch (err) {
        setStatus(err?.message || "Could not trace Python execution.");
    } finally {
        btn.disabled = false;
    }
}
