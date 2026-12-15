(function () {
    let allProblems = [];
    let filteredProblems = [];
    let activeProblem = null;
    let activeLang = "python";
    let hintIndex = 0;
    let editorControl = null;
    const draftCode = new Map();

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
            btn.addEventListener("click", () => selectProblem(problem));
            list.appendChild(btn);
        });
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

        if (editor) {
            const saved = draftCode.get(draftKey(problem.id, activeLang));
            editor.value = saved !== undefined ? saved : getStarterFor(problem, activeLang);
            editorControl?.refresh();
        }
        setStatus(
            activeLang === "python" || activeLang === "javascript"
                ? "Ready · Piston/Judge0 remote or browser fallback"
                : "Ready · Requires configured remote Piston or Judge0 sandbox"
        );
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
        setStatus(`${allPass ? "All test cases passed" : "Some test cases failed"} · ${suffixNote}`);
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
