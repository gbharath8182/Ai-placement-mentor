(function () {
    let allProblems = [];
    let filteredProblems = [];
    let activeProblem = null;
    let activeLang = "python";
    let hintIndex = 0;
    let editorControl = null;
    let sandboxCaps = null;
    const draftCode = new Map();

    function providerLabel(provider) {
        if (provider === "piston") return "Piston";
        if (provider === "judge0") return "Judge0";
        return "Remote";
    }

    function readyStatusForLang(lang) {
        if (sandboxCaps?.remote_configured) {
            return `Ready · Server-verified ${providerLabel(sandboxCaps.provider)} sandbox`;
        }
        return lang === "python" || lang === "javascript"
            ? "Ready · Browser Python/JS sandbox (connect Piston/Judge0 for server grading)"
            : "Remote sandbox not configured · Switch to Python 3 or JavaScript for browser runs";
    }

    function syncTraceButton() {
        const traceBtn = document.getElementById("dsa-trace-btn");
        const traceStage = document.getElementById("dsa-trace-stage");
        const isPython = activeLang === "python";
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
        const subtitle = document.getElementById("dsa-subtitle");
        if (!subtitle) return;
        const prefix = "Curated coding problems tagged by pattern and companies where similar questions are commonly tested (guidance only, not leaked interview history). ";
        if (sandboxCaps?.remote_configured) {
            subtitle.textContent = `${prefix}Server-verified grading across Python 3, JavaScript, C++, C, and Java via ${providerLabel(sandboxCaps.provider)}.`;
        } else {
            subtitle.textContent = `${prefix}Runs via Piston/Judge0 or browser Python/JS.`;
        }
    }

    async function loadSandboxCapabilities() {
        try {
            const res = await fetch("/practice/capabilities", { cache: "no-store" });
            if (!res.ok) return;
            sandboxCaps = await res.json();
            syncSandboxSubtitle();
            if (activeProblem) setStatus(readyStatusForLang(activeLang));
        } catch { }
    }
    const failStreakByProblem = new Map();
    const lastFailureByProblem = new Map();

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function setStatus(text) {
        const statusEl = document.getElementById("dsa-run-status");
        if (statusEl) statusEl.textContent = text;
    }

    function draftKey(problemId, lang) {
        return `${problemId}:${lang}`;
    }

    function getStarterFor(problem, lang) {
        return problem?.starter_templates?.[lang] || problem?.starter_code || "";
    }

    function populateFilters(data) {
        const patternSelect = document.getElementById("dsa-pattern-filter");
        const companySelect = document.getElementById("dsa-company-filter");
        if (patternSelect && patternSelect.options.length <= 1) {
            (data.patterns || []).forEach(p => {
                const opt = document.createElement("option");
                opt.value = p;
                opt.textContent = p;
                patternSelect.appendChild(opt);
            });
        }
        if (companySelect && companySelect.options.length <= 1) {
            (data.companies || []).forEach(c => {
                const opt = document.createElement("option");
                opt.value = c;
                opt.textContent = c;
                companySelect.appendChild(opt);
            });
        }
        const badge = document.getElementById("dsa-progress-badge");
        if (badge) {
            badge.textContent = `${data.solved_count || 0} / ${data.total || 55} Solved`;
        }
    }

    function applyFilters() {
        const q = (document.getElementById("dsa-search")?.value || "").trim().toLowerCase();
        const pattern = document.getElementById("dsa-pattern-filter")?.value || "";
        const difficulty = document.getElementById("dsa-difficulty-filter")?.value || "";
        const company = (document.getElementById("dsa-company-filter")?.value || "").toLowerCase();

        filteredProblems = allProblems.filter(item => {
            if (pattern && item.pattern !== pattern) return false;
            if (difficulty && item.difficulty !== difficulty) return false;
            if (company && !(item.companies || []).some(c => c.toLowerCase() === company)) return false;
            if (q) {
                const hay = `${item.title} ${item.pattern} ${(item.companies || []).join(" ")}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        renderProblemList();
    }

    function renderProblemList() {
        const list = document.getElementById("dsa-problem-list");
        const countEl = document.getElementById("dsa-count");
        if (countEl) countEl.textContent = String(filteredProblems.length);
        if (!list) return;
        list.replaceChildren();
        if (!filteredProblems.length) {
            list.appendChild(el("p", "muted-text", "No DSA problems match the active filters."));
            return;
        }
        filteredProblems.forEach(problem => {
            const btn = el("button", `btn-secondary`);
            btn.type = "button";
            btn.style.textAlign = "left";
            btn.style.display = "flex";
            btn.style.justifyContent = "space-between";
            btn.style.alignItems = "center";
            btn.style.gap = "8px";
            if (activeProblem && activeProblem.id === problem.id) {
                btn.style.borderColor = "var(--accent-primary, #69d9c8)";
            }

            const left = el("span", "");
            left.append(
                el("strong", "", `${problem.solved ? "✓ " : ""}${problem.title}`),
                document.createElement("br"),
                el("small", "muted-text", `${problem.pattern} · ${(problem.companies || []).slice(0, 2).join(", ")}`),
            );
            const diff = el("span", "detail-chip", problem.difficulty.toUpperCase());
            btn.append(left, diff);
            btn.addEventListener("click", () => {
                selectProblem(problem);
                setProblemDrawer(false);
            });
            list.appendChild(btn);
        });
    }

    function setProblemDrawer(open) {
        const drawer = document.getElementById("dsa-list-drawer");
        const toggle = document.getElementById("dsa-list-toggle-btn");
        if (!drawer) return;
        const next = Boolean(open);
        drawer.hidden = !next;
        toggle?.setAttribute("aria-expanded", String(next));
    }

    function stepProblem(delta) {
        if (!filteredProblems.length) return;
        const idx = activeProblem ? filteredProblems.findIndex(p => p.id === activeProblem.id) : -1;
        const nextIdx = idx < 0 ? 0 : (idx + delta + filteredProblems.length) % filteredProblems.length;
        selectProblem(filteredProblems[nextIdx]);
    }

    function selectProblem(problem) {
        const editor = document.getElementById("dsa-editor");
        if (activeProblem && editor) {
            draftCode.set(draftKey(activeProblem.id, activeLang), editor.value);
        }
        activeProblem = problem;
        hintIndex = 0;

        document.getElementById("dsa-active-pattern").textContent = problem.pattern;
        document.getElementById("dsa-active-difficulty").textContent = problem.difficulty.toUpperCase();
        document.getElementById("dsa-active-title").textContent = `${problem.solved ? "✓ " : ""}${problem.title}`;
        document.getElementById("dsa-active-desc").textContent = problem.description;

        const companiesEl = document.getElementById("dsa-active-companies");
        companiesEl.replaceChildren();
        (problem.companies || []).forEach(c => companiesEl.appendChild(el("span", "detail-chip", c)));

        const examplesEl = document.getElementById("dsa-active-examples");
        examplesEl.replaceChildren();
        (problem.examples || []).forEach((ex, idx) => {
            const pre = el("pre", "glass-panel");
            pre.style.padding = "10px 12px";
            pre.style.margin = "0";
            pre.style.overflowX = "auto";
            pre.textContent = `Example ${idx + 1}\n${ex}`;
            examplesEl.appendChild(pre);
        });

        const constraintsEl = document.getElementById("dsa-active-constraints");
        constraintsEl.replaceChildren();
        (problem.constraints || []).forEach(c => constraintsEl.appendChild(el("li", "", c)));

        document.getElementById("dsa-hint-text").textContent = "";
        document.getElementById("dsa-test-results").replaceChildren();
        const traceStage = document.getElementById("dsa-trace-stage");
        if (traceStage) { traceStage.replaceChildren(); traceStage.classList.add("hidden"); }
        syncSocraticNudge(problem.id);

        if (editor) {
            const saved = draftCode.get(draftKey(problem.id, activeLang));
            editor.value = saved !== undefined ? saved : getStarterFor(problem, activeLang);
            editorControl?.refresh();
        }
        setStatus(readyStatusForLang(activeLang));
        renderProblemList();
    }

    function renderTestResults(results, suffixNote) {
        const box = document.getElementById("dsa-test-results");
        box.replaceChildren();
        results.forEach((res, idx) => {
            const card = el("div", "glass-panel");
            card.style.padding = "10px 12px";
            const head = el("strong", "", `Case ${idx + 1}: ${res.passed ? "Passed" : "Failed"}`);
            const detail = el("pre", "muted-text");
            detail.style.margin = "6px 0 0";
            detail.style.whiteSpace = "pre-wrap";
            const actualOut = res.actual || res.stderr || "[no output]";
            detail.textContent = `Input:\n${res.input}\nExpected: ${res.expected}\nActual: ${actualOut}`;
            card.append(head, detail);
            box.appendChild(card);
        });
        const allPass = results.length > 0 && results.every(r => r.passed);
        if (activeProblem) {
            if (allPass) {
                failStreakByProblem.set(activeProblem.id, 0);
                lastFailureByProblem.delete(activeProblem.id);
            } else {
                const count = (failStreakByProblem.get(activeProblem.id) || 0) + 1;
                failStreakByProblem.set(activeProblem.id, count);
                const failed = results.find(r => !r.passed) || results[0];
                if (failed) {
                    const out = (failed.actual || failed.stderr || "[no output]").slice(0, 600);
                    lastFailureByProblem.set(activeProblem.id, `Input: ${failed.input}\nExpected: ${failed.expected}\nActual/Stderr: ${out}`);
                }
            }
            syncSocraticNudge(activeProblem.id);
        }
        setStatus(`${allPass ? "All test cases passed" : "Some test cases failed"} · ${suffixNote}`);
    }

    function syncSocraticNudge(problemId) {
        const box = document.getElementById("dsa-socratic-nudge");
        const reply = document.getElementById("dsa-socratic-reply");
        if (!box) return;
        const fails = failStreakByProblem.get(problemId) || 0;
        box.classList.toggle("hidden", fails < 2);
        if (reply && fails < 2) {
            reply.textContent = "";
            reply.classList.add("hidden");
        }
    }

    async function requestSocraticNudge() {
        if (!activeProblem) return;
        const btn = document.getElementById("dsa-socratic-btn");
        const reply = document.getElementById("dsa-socratic-reply");
        const editor = document.getElementById("dsa-editor");
        if (!btn || !reply || btn.disabled) return;

        const isSignedIn = typeof isAuthenticated === "function"
            ? isAuthenticated()
            : Boolean((typeof getUser === "function" && getUser()) || (typeof getAccessToken === "function" && getAccessToken()));
        if (!isSignedIn) {
            const firstHint = activeProblem.hints?.[0] || "Trace your boundary inputs by hand step-by-step.";
            reply.textContent = `Sign in for code-aware AI nudges. Built-in hint: ${firstHint}`;
            reply.classList.remove("hidden");
            return;
        }

        btn.disabled = true;
        reply.classList.remove("hidden");
        reply.textContent = "Reading your code and failing test case…";
        try {
            const res = await authFetch("/ai/chat", {
                method: "POST",
                body: {
                    topic_slug: activeProblem.topic_slug || "general-mentor",
                    message: `I failed 2+ runs on "${activeProblem.title}". Give me a 2-sentence Socratic hint for the bug without giving away the solution.`,
                    code: (editor?.value || "").slice(0, 12000),
                    language: activeLang,
                    test_summary: lastFailureByProblem.get(activeProblem.id) || "",
                    socratic: true,
                },
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(typeof err.detail === "string" ? err.detail : "Tutor temporarily unavailable.");
            }
            const reader = res.body?.getReader?.();
            if (!reader) {
                const firstHint = activeProblem.hints?.[0] || "Check your edge case handling.";
                reply.textContent = firstHint;
                return;
            }
            const decoder = new TextDecoder();
            let buffer = "";
            let text = "";
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop() || "";
                for (const line of lines) {
                    if (!line.startsWith("data:")) continue;
                    const payload = line.slice(5).trim();
                    if (!payload || payload === "[DONE]") continue;
                    try {
                        const obj = JSON.parse(payload);
                        if (obj?.error?.message) throw new Error(obj.error.message);
                        const delta = obj?.choices?.[0]?.delta?.content;
                        if (delta) {
                            text += delta;
                            reply.textContent = text;
                        }
                    } catch (e) {
                        if (e.message && e.message !== "Unexpected end of JSON input") throw e;
                    }
                }
            }
            if (!text.trim()) reply.textContent = activeProblem.hints?.[0] || "Inspect your edge-case branch.";
        } catch (err) {
            const fallbackHint = activeProblem.hints?.[0] ? ` Fallback hint: ${activeProblem.hints[0]}` : "";
            reply.textContent = `${err.message || "Nudge unavailable."}${fallbackHint}`;
        } finally {
            btn.disabled = false;
        }
    }

    function initSplitResizer() {
        const grid = document.getElementById("dsa-workspace-grid");
        const resizer = document.getElementById("dsa-resizer");
        if (!grid || !resizer) return;
        const clampWidth = w => {
            const max = Math.max(320, Math.round((grid.getBoundingClientRect().width || 1100) * 0.65));
            return Math.max(280, Math.min(max, Math.round(w)));
        };
        try {
            const saved = Number(localStorage.getItem("dsa-split-width"));
            if (saved >= 280 && saved <= 760) grid.style.setProperty("--dsa-split-width", `${saved}px`);
        } catch { }
        const updateFromX = clientX => {
            const rect = grid.getBoundingClientRect();
            const width = clampWidth(clientX - rect.left);
            grid.style.setProperty("--dsa-split-width", `${width}px`);
            try { localStorage.setItem("dsa-split-width", String(width)); } catch { }
        };
        resizer.addEventListener("pointerdown", event => {
            event.preventDefault();
            resizer.classList.add("is-dragging");
            resizer.setPointerCapture?.(event.pointerId);
            const onMove = e => updateFromX(e.clientX);
            const onUp = () => {
                resizer.classList.remove("is-dragging");
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
            };
            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
        });
        resizer.addEventListener("keydown", event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const current = parseInt(getComputedStyle(grid).getPropertyValue("--dsa-split-width"), 10) || 330;
            const next = clampWidth(current + (event.key === "ArrowRight" ? 24 : -24));
            grid.style.setProperty("--dsa-split-width", `${next}px`);
            try { localStorage.setItem("dsa-split-width", String(next)); } catch { }
        });
    }

    async function runAndVerify() {
        if (!activeProblem) return;
        const btn = document.getElementById("dsa-submit-btn");
        const editor = document.getElementById("dsa-editor");
        if (!btn || !editor || btn.disabled) return;
        btn.disabled = true;
        const code = editor.value;
        setStatus("Running test cases…");

        try {
            const isSignedIn = typeof getAccessToken === "function" ? Boolean(getAccessToken() || getUser()) : Boolean(getUser());
            let payload = null;
            let suffixNote = "Server-verified sandbox";

            if (isSignedIn) {
                const response = await authFetch(`/practice/${encodeURIComponent(activeProblem.id)}/submit`, {
                    method: "POST",
                    body: { language: activeLang, code },
                });
                if (response.ok) {
                    payload = await response.json();
                    suffixNote = `Server-verified ${providerLabel(payload.provider || sandboxCaps?.provider)} sandbox`;
                    if (payload.overall_passed) {
                        activeProblem.solved = true;
                        const solvedCount = allProblems.filter(p => p.solved).length;
                        document.getElementById("dsa-progress-badge").textContent = `${solvedCount} / ${allProblems.length} Solved`;
                        renderProblemList();
                    }
                } else if (response.status === 503 && window.BrowserCodeRunner?.supports(activeLang)) {
                    payload = await window.BrowserCodeRunner.run(activeLang, code, activeProblem.test_cases, setStatus);
                    suffixNote = "Verified locally in browser sandbox (configure Piston or Judge0 for server-verified mastery)";
                } else {
                    const err = await response.json().catch(() => ({}));
                    throw new Error(typeof err.detail === "string" ? err.detail : "Remote sandbox unavailable.");
                }
            } else if (window.BrowserCodeRunner?.supports(activeLang)) {
                payload = await window.BrowserCodeRunner.run(activeLang, code, activeProblem.test_cases, setStatus);
                suffixNote = "Browser preview only (sign in + configure Piston/Judge0 to record progress)";
            } else {
                throw new Error("Sign in and configure Piston/Judge0 for compiled languages, or switch to Python/JavaScript.");
            }

            renderTestResults(payload.results || [], suffixNote);
            if (isSignedIn && typeof trackActivity === "function") {
                trackActivity("dsa_practice", 1, activeProblem.topic_slug);
            }
        } catch (err) {
            setStatus(err.message || "Execution failed.");
        } finally {
            btn.disabled = false;
        }
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const editor = document.getElementById("dsa-editor");
        if (editor && typeof window.enhanceCodeEditor === "function") {
            editorControl = window.enhanceCodeEditor(editor, { onRun: runAndVerify });
        }

        const params = new URLSearchParams(window.location.search || "");
        const slugParam = params.get("slug");
        const patternParam = params.get("pattern");
        syncTraceButton();
        loadSandboxCapabilities();

        try {
            const fetcher = typeof authFetch === "function" ? authFetch : fetch;
            const res = await fetcher("/dsa/problems");
            if (!res.ok) throw new Error("Could not load DSA track.");
            const data = await res.json();
            allProblems = Array.isArray(data.problems) ? data.problems : [];
            populateFilters(data);
            if (patternParam) {
                const pf = document.getElementById("dsa-pattern-filter");
                if (pf) pf.value = patternParam;
            }
            applyFilters();
            const initial = (slugParam && allProblems.find(p => p.slug === slugParam)) || filteredProblems[0] || allProblems[0];
            if (initial) selectProblem(initial);
        } catch (err) {
            setStatus(err.message || "Failed to load DSA track.");
        }

        ["dsa-search", "dsa-pattern-filter", "dsa-difficulty-filter", "dsa-company-filter"].forEach(id => {
            document.getElementById(id)?.addEventListener("input", applyFilters);
            document.getElementById(id)?.addEventListener("change", applyFilters);
        });

        document.getElementById("dsa-lang-select")?.addEventListener("change", event => {
            if (activeProblem && editor) {
                draftCode.set(draftKey(activeProblem.id, activeLang), editor.value);
            }
            activeLang = event.target.value;
            if (activeProblem && editor) {
                const saved = draftCode.get(draftKey(activeProblem.id, activeLang));
                editor.value = saved !== undefined ? saved : getStarterFor(activeProblem, activeLang);
                editorControl?.refresh();
                syncTraceButton();
                setStatus(readyStatusForLang(activeLang));
            }
        });

        document.getElementById("dsa-hint-btn")?.addEventListener("click", () => {
            if (!activeProblem?.hints?.length) return;
            const hint = activeProblem.hints[hintIndex % activeProblem.hints.length];
            hintIndex += 1;
            document.getElementById("dsa-hint-text").textContent = `Hint ${((hintIndex - 1) % activeProblem.hints.length) + 1}: ${hint}`;
        });

        document.getElementById("dsa-reset-btn")?.addEventListener("click", () => {
            if (!activeProblem || !editor) return;
            editor.value = getStarterFor(activeProblem, activeLang);
            draftCode.set(draftKey(activeProblem.id, activeLang), editor.value);
            editorControl?.refresh();
            setStatus("Starter code restored.");
        });

        document.getElementById("dsa-submit-btn")?.addEventListener("click", runAndVerify);
        document.getElementById("dsa-trace-btn")?.addEventListener("click", async () => {
            if (!activeProblem || !editor) return;
            const btn = document.getElementById("dsa-trace-btn");
            const stage = document.getElementById("dsa-trace-stage");
            if (!btn || !stage || btn.disabled) return;
            if (activeLang !== "python") {
                setStatus("Step-by-step tracing currently supports Python 3.");
                return;
            }
            if (!window.BrowserCodeRunner?.tracePython || !window.SimulationStudio?.createTraceDebugger) return;
            btn.disabled = true;
            try {
                const sampleIn = activeProblem.test_cases?.[0]?.input || "";
                const res = await window.BrowserCodeRunner.tracePython(editor.value, sampleIn, setStatus);
                stage.classList.remove("hidden");
                window.SimulationStudio.createTraceDebugger(stage, { ...res, sourceCode: editor.value });
                setStatus(`Traced ${res.steps?.length || 0} Python steps on Case 1 input.`);
            } catch (err) {
                setStatus(err?.message || "Python step trace failed.");
            } finally {
                btn.disabled = false;
            }
        });
        document.getElementById("dsa-socratic-btn")?.addEventListener("click", requestSocraticNudge);
        document.getElementById("dsa-list-toggle-btn")?.addEventListener("click", () => {
            const drawer = document.getElementById("dsa-list-drawer");
            setProblemDrawer(Boolean(drawer?.hidden));
        });
        document.getElementById("dsa-list-close-btn")?.addEventListener("click", () => setProblemDrawer(false));
        document.getElementById("dsa-prev-btn")?.addEventListener("click", () => stepProblem(-1));
        document.getElementById("dsa-next-btn")?.addEventListener("click", () => stepProblem(1));
        initSplitResizer();

        document.getElementById("dsa-ask-mentor-btn")?.addEventListener("click", () => {
            if (!activeProblem) return;
            try {
                sessionStorage.setItem("mentor_dsa_preload", JSON.stringify({
                    title: activeProblem.title,
                    pattern: activeProblem.pattern,
                    difficulty: activeProblem.difficulty,
                    language: activeLang,
                    code: editor?.value || "",
                }));
            } catch { }
            window.location.href = `/mentor?topic=${encodeURIComponent(activeProblem.topic_slug || "general-mentor")}`;
        });
    });
})();
