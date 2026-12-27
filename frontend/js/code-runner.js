(function () {
    const PYODIDE_INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";
    const PYODIDE_SCRIPT_URL = `${PYODIDE_INDEX_URL}pyodide.js`;
    let pythonWorker = null;
    let pythonQueue = Promise.resolve();

    function normalizeOut(value) {
        return String(value ?? "").replace(/\r\n/g, "\n").trim();
    }

    function runJavaScriptCase(code, testCase, timeoutMs = 3000) {
        return new Promise(resolve => {
            if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: "",
                    stderr: "Browser Web Worker sandbox is unavailable in this environment.",
                    passed: false,
                    runtime: "browser",
                });
                return;
            }
            const workerSrc = `
                self.onmessage = function(e) {
                    const { code, stdinText } = e.data;
                    const lines = String(stdinText || "").split(/\\r?\\n/);
                    let cursor = 0;
                    const out = [];
                    const err = [];
                    const fmt = args => args.map(v => typeof v === "object" ? JSON.stringify(v) : String(v)).join(" ");
                    self.prompt = () => (cursor < lines.length ? lines[cursor++] : "");
                    self.alert = () => {};
                    self.confirm = () => false;
                    self.console = {
                        log: (...a) => out.push(fmt(a)),
                        info: (...a) => out.push(fmt(a)),
                        warn: (...a) => err.push(fmt(a)),
                        error: (...a) => err.push(fmt(a)),
                    };
                    try {
                        const fn = new Function(code);
                        fn();
                        self.postMessage({ stdout: out.join("\\n"), stderr: err.join("\\n"), exitCode: 0 });
                    } catch (ex) {
                        self.postMessage({ stdout: out.join("\\n"), stderr: (err.length ? err.join("\\n") + "\\n" : "") + (ex && ex.stack ? ex.stack : String(ex)), exitCode: 1 });
                    }
                };
            `;
            const blobUrl = URL.createObjectURL(new Blob([workerSrc], { type: "application/javascript" }));
            const worker = new Worker(blobUrl);
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                worker.terminate();
                URL.revokeObjectURL(blobUrl);
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: "",
                    stderr: "Execution timed out (3s limit).",
                    passed: false,
                    runtime: "browser-js",
                });
            }, timeoutMs);
            worker.onmessage = event => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                worker.terminate();
                URL.revokeObjectURL(blobUrl);
                const { stdout = "", stderr = "", exitCode = 0 } = event.data || {};
                const passed = exitCode === 0 && !stderr && normalizeOut(stdout) === normalizeOut(testCase.expected_output);
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: stdout,
                    stderr,
                    passed,
                    runtime: "browser-js",
                });
            };
            worker.onerror = err => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                worker.terminate();
                URL.revokeObjectURL(blobUrl);
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: "",
                    stderr: err?.message || "JavaScript worker execution failed.",
                    passed: false,
                    runtime: "browser-js",
                });
            };
            worker.postMessage({ code, stdinText: testCase.input });
        });
    }

    function createPythonWorker() {
        const workerSrc = `
            importScripts(${JSON.stringify(PYODIDE_SCRIPT_URL)});
            let pyodideReady = null;
            async function ensurePyodide() {
                if (!pyodideReady) {
                    pyodideReady = loadPyodide({ indexURL: ${JSON.stringify(PYODIDE_INDEX_URL)} });
                }
                return await pyodideReady;
            }
            self.onmessage = async function(e) {
                const { id, code, stdinText, mode = "run" } = e.data;
                try {
                    self.postMessage({ id, type: "status", status: "Loading Python WebAssembly runtime…" });
                    const pyodide = await ensurePyodide();
                    self.postMessage({ id, type: "status", status: mode === "trace" ? "Tracing Python execution steps in browser…" : "Running Python code in browser…" });
                    pyodide.globals.set("__user_code__", String(code || ""));
                    pyodide.globals.set("__user_stdin__", String(stdinText || ""));
                    if (mode === "trace") {
                        const traceJson = await pyodide.runPythonAsync([
                            "import io, json, sys, traceback",
                            "_stdout_buf = io.StringIO()",
                            "_stderr_buf = io.StringIO()",
                            "_orig_stdout, _orig_stderr, _orig_stdin = sys.stdout, sys.stderr, sys.stdin",
                            "sys.stdin = io.StringIO(__user_stdin__ if __user_stdin__ != '' else chr(10))",
                            "sys.stdout = _stdout_buf",
                            "sys.stderr = _stderr_buf",
                            "_steps = []",
                            "_truncated = False",
                            "_call_depth = 0",
                            "_MAX_STEPS = 200",
                            "def _safe_locals(frame):",
                            "    out = {}",
                            "    for k, v in frame.f_locals.items():",
                            "        if str(k).startswith('_'): continue",
                            "        try: val = repr(v)",
                            "        except Exception: val = '<unprintable>'",
                            "        if len(val) > 48: val = val[:45] + '...'",
                            "        out[str(k)] = val",
                            "        if len(out) >= 8: break",
                            "    return out",
                            "def _tracer(frame, event, arg):",
                            "    global _truncated, _call_depth",
                            "    if frame.f_code.co_filename != 'main.py':",
                            "        return None",
                            "    if event == 'call': _call_depth += 1",
                            "    if len(_steps) >= _MAX_STEPS:",
                            "        _truncated = True",
                            "        sys.settrace(None)",
                            "        return None",
                            "    if event in ('call', 'line', 'return'):",
                            "        _steps.append({'line': frame.f_lineno, 'event': event, 'func': frame.f_code.co_name, 'depth': max(0, _call_depth - 1), 'locals': _safe_locals(frame), 'stdout': _stdout_buf.getvalue()[-300:]})",
                            "    if event == 'return': _call_depth = max(0, _call_depth - 1)",
                            "    return _tracer",
                            "_exit_code = 0",
                            "try:",
                            "    _ns = {'__name__': '__main__'}",
                            "    _compiled = compile(__user_code__, 'main.py', 'exec')",
                            "    sys.settrace(_tracer)",
                            "    exec(_compiled, _ns)",
                            "except SystemExit as _se:",
                            "    _code_val = _se.code",
                            "    _exit_code = 0 if (_code_val is None or _code_val == 0) else 1",
                            "except Exception:",
                            "    _exit_code = 1",
                            "    traceback.print_exc(file=_stderr_buf)",
                            "finally:",
                            "    sys.settrace(None)",
                            "    sys.stdout, sys.stderr, sys.stdin = _orig_stdout, _orig_stderr, _orig_stdin",
                            "json.dumps({'steps': _steps, 'truncated': _truncated, 'stdout': _stdout_buf.getvalue(), 'stderr': _stderr_buf.getvalue(), 'exitCode': _exit_code})",
                        ].join(String.fromCharCode(10)));
                        const parsedTrace = JSON.parse(traceJson);
                        self.postMessage({ id, type: "result", ...parsedTrace });
                        return;
                    }
                    const resJson = await pyodide.runPythonAsync([
                        "import io, json, sys, traceback",
                        "_stdout_buf = io.StringIO()",
                        "_stderr_buf = io.StringIO()",
                        "_orig_stdout, _orig_stderr, _orig_stdin = sys.stdout, sys.stderr, sys.stdin",
                        "sys.stdin = io.StringIO(__user_stdin__ if __user_stdin__ != '' else chr(10))",
                        "sys.stdout = _stdout_buf",
                        "sys.stderr = _stderr_buf",
                        "_exit_code = 0",
                        "try:",
                        "    _ns = {'__name__': '__main__'}",
                        "    exec(compile(__user_code__, 'main.py', 'exec'), _ns)",
                        "except SystemExit as _se:",
                        "    _code_val = _se.code",
                        "    _exit_code = 0 if (_code_val is None or _code_val == 0) else 1",
                        "except Exception:",
                        "    _exit_code = 1",
                        "    traceback.print_exc(file=_stderr_buf)",
                        "finally:",
                        "    sys.stdout, sys.stderr, sys.stdin = _orig_stdout, _orig_stderr, _orig_stdin",
                        "json.dumps({'stdout': _stdout_buf.getvalue(), 'stderr': _stderr_buf.getvalue(), 'exitCode': _exit_code})",
                    ].join(String.fromCharCode(10)));
                    const parsed = JSON.parse(resJson);
                    self.postMessage({ id, type: "result", ...parsed });
                } catch (err) {
                    self.postMessage({
                        id,
                        type: "result",
                        stdout: "",
                        stderr: "Could not load Python runtime: " + (err && err.message ? err.message : String(err)),
                        exitCode: 1,
                    });
                }
            };
        `;
        const blobUrl = URL.createObjectURL(new Blob([workerSrc], { type: "application/javascript" }));
        return { worker: new Worker(blobUrl), blobUrl };
    }

    function runPythonCase(code, testCase, onStatus, timeoutMs = 25000) {
        const task = () => new Promise(resolve => {
            if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: "",
                    stderr: "Browser Web Worker sandbox is unavailable in this environment.",
                    passed: false,
                    runtime: "browser-python",
                });
                return;
            }
            if (!pythonWorker) {
                pythonWorker = createPythonWorker();
            }
            const reqId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
            let settled = false;
            const cleanup = () => {
                if (!pythonWorker) return;
                pythonWorker.worker.removeEventListener("message", onMessage);
                pythonWorker.worker.removeEventListener("error", onError);
            };
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                try {
                    pythonWorker.worker.terminate();
                    URL.revokeObjectURL(pythonWorker.blobUrl);
                } catch { }
                pythonWorker = null;
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: "",
                    stderr: "Python execution timed out (possible infinite loop or slow runtime download).",
                    passed: false,
                    runtime: "browser-python",
                });
            }, timeoutMs);

            function onMessage(event) {
                const msg = event.data || {};
                if (msg.id !== reqId) return;
                if (msg.type === "status") {
                    if (typeof onStatus === "function") onStatus(msg.status);
                    return;
                }
                if (msg.type === "result") {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    cleanup();
                    const stdout = msg.stdout || "";
                    const stderr = msg.stderr || "";
                    const exitCode = msg.exitCode || 0;
                    if (Array.isArray(msg.steps)) {
                        resolve({
                            steps: msg.steps,
                            truncated: Boolean(msg.truncated),
                            stdout,
                            stderr,
                            exitCode,
                            runtime: "browser-python-trace",
                        });
                        return;
                    }
                    const passed = exitCode === 0 && !stderr && normalizeOut(stdout) === normalizeOut(testCase.expected_output);
                    resolve({
                        input: testCase.input,
                        expected: testCase.expected_output,
                        actual: stdout,
                        stderr,
                        passed,
                        runtime: "browser-python",
                    });
                }
            }

            function onError(err) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                cleanup();
                try {
                    pythonWorker.worker.terminate();
                    URL.revokeObjectURL(pythonWorker.blobUrl);
                } catch { }
                pythonWorker = null;
                resolve({
                    input: testCase.input,
                    expected: testCase.expected_output,
                    actual: "",
                    stderr: err?.message || "Python WebAssembly worker error. Check network access for Pyodide CDN.",
                    passed: false,
                    runtime: "browser-python",
                });
            }

            pythonWorker.worker.addEventListener("message", onMessage);
            pythonWorker.worker.addEventListener("error", onError);
            pythonWorker.worker.postMessage({ id: reqId, code, stdinText: testCase.input, mode: testCase.mode || "run" });
        });
        pythonQueue = pythonQueue.then(task, task);
        return pythonQueue;
    }

    async function run(language, code, testCases, onStatus) {
        if (language !== "python" && language !== "javascript") {
            throw new Error(`Browser execution supports Python 3 and JavaScript. Connect a Piston or Judge0 sandbox to run ${language.toUpperCase()}.`);
        }
        const results = [];
        for (let i = 0; i < testCases.length; i += 1) {
            const testCase = testCases[i];
            if (typeof onStatus === "function") {
                onStatus(language === "python"
                    ? `Running test ${i + 1}/${testCases.length} in browser Python 3…`
                    : `Running test ${i + 1}/${testCases.length} in browser JavaScript…`);
            }
            const res = language === "python"
                ? await runPythonCase(code, testCase, onStatus)
                : await runJavaScriptCase(code, testCase);
            res.test_case_index = i;
            results.push(res);
        }
        return {
            results,
            overall_passed: results.every(r => r.passed),
            runtime: language === "python" ? "browser-python" : "browser-js",
        };
    }

    function tracePython(code, stdinText = "", onStatus) {
        return runPythonCase(code, { input: String(stdinText || ""), expected_output: "", mode: "trace" }, onStatus, 25000);
    }

    window.BrowserCodeRunner = {
        supports(language) {
            return language === "python" || language === "javascript";
        },
        run,
        tracePython,
    };
})();
