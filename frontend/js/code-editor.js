(function () {
    function countLines(text) {
        return text ? text.split("\n").length : 1;
    }

    function updateLineNumbers(textarea, gutter) {
        const lines = countLines(textarea.value);
        const existing = gutter.childElementCount || gutter.textContent.split("\n").length;
        if (existing === lines && gutter.dataset.lines === String(lines)) return;
        gutter.dataset.lines = String(lines);
        const numbers = [];
        for (let i = 1; i <= lines; i += 1) numbers.push(String(i));
        gutter.textContent = numbers.join("\n");
    }

    function updateCursor(textarea, statusNode) {
        if (!statusNode) return;
        const pos = textarea.selectionStart || 0;
        const before = textarea.value.slice(0, pos);
        const rows = before.split("\n");
        const line = rows.length;
        const col = rows[rows.length - 1].length + 1;
        statusNode.textContent = `Ln ${line}, Col ${col}`;
    }

    window.enhanceCodeEditor = function enhanceCodeEditor(textarea, options = {}) {
        if (!textarea || !textarea.parentElement || textarea.dataset.enhanced === "true") return null;
        if (typeof textarea.setSelectionRange !== "function") return null;
        textarea.dataset.enhanced = "true";

        const shell = document.createElement("div");
        shell.className = "code-editor-shell";
        const gutter = document.createElement("pre");
        gutter.className = "code-editor-gutter";
        gutter.setAttribute("aria-hidden", "true");

        const parent = textarea.parentElement;
        parent.insertBefore(shell, textarea);
        shell.append(gutter, textarea);

        const footer = document.createElement("div");
        footer.className = "code-editor-footer";
        const cursor = document.createElement("span");
        cursor.className = "code-editor-cursor";
        cursor.textContent = "Ln 1, Col 1";
        const hint = document.createElement("span");
        hint.className = "code-editor-shortcut";
        hint.textContent = "Ctrl+Enter to run · Esc to leave editor";
        let indentOnTab = true;
        const tabToggle = document.createElement("button");
        tabToggle.type = "button";
        tabToggle.className = "code-editor-tab-toggle";
        tabToggle.setAttribute("aria-pressed", "true");
        tabToggle.textContent = "Tab: 4 spaces";
        tabToggle.addEventListener("click", () => {
            indentOnTab = !indentOnTab;
            tabToggle.setAttribute("aria-pressed", String(indentOnTab));
            tabToggle.textContent = indentOnTab ? "Tab: 4 spaces" : "Tab: Move focus";
        });
        footer.append(cursor, hint, tabToggle);
        shell.after(footer);

        function refresh() {
            updateLineNumbers(textarea, gutter);
            updateCursor(textarea, cursor);
            gutter.scrollTop = textarea.scrollTop;
        }

        textarea.addEventListener("input", refresh);
        textarea.addEventListener("keyup", () => updateCursor(textarea, cursor));
        textarea.addEventListener("click", () => updateCursor(textarea, cursor));
        textarea.addEventListener("focus", () => updateCursor(textarea, cursor));
        textarea.addEventListener("scroll", () => { gutter.scrollTop = textarea.scrollTop; });

        textarea.addEventListener("keydown", event => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                if (typeof options.onRun === "function") {
                    event.preventDefault();
                    options.onRun();
                }
                return;
            }
            if (event.key === "Escape") {
                textarea.blur();
                return;
            }
            if (event.key === "Tab" && indentOnTab) {
                event.preventDefault();
                const start = textarea.selectionStart;
                const end = textarea.selectionEnd;
                const value = textarea.value;
                if (event.shiftKey) {
                    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
                    const lineText = value.slice(lineStart, end);
                    if (lineText.startsWith("    ")) {
                        textarea.value = value.slice(0, lineStart) + value.slice(lineStart + 4);
                        textarea.setSelectionRange(Math.max(lineStart, start - 4), Math.max(lineStart, end - 4));
                    } else if (lineText.startsWith("\t")) {
                        textarea.value = value.slice(0, lineStart) + value.slice(lineStart + 1);
                        textarea.setSelectionRange(Math.max(lineStart, start - 1), Math.max(lineStart, end - 1));
                    }
                } else {
                    textarea.value = value.slice(0, start) + "    " + value.slice(end);
                    textarea.setSelectionRange(start + 4, start + 4);
                }
                refresh();
                return;
            }
            if (event.key === "Enter") {
                const start = textarea.selectionStart;
                const end = textarea.selectionEnd;
                const value = textarea.value;
                const lineStart = value.lastIndexOf("\n", start - 1) + 1;
                const currentLine = value.slice(lineStart, start);
                const indentMatch = currentLine.match(/^\s*/);
                let indent = indentMatch ? indentMatch[0] : "";
                const trimmed = currentLine.trimEnd();
                if (trimmed.endsWith(":") || trimmed.endsWith("{")) indent += "    ";
                if (indent) {
                    event.preventDefault();
                    textarea.value = value.slice(0, start) + "\n" + indent + value.slice(end);
                    const nextPos = start + 1 + indent.length;
                    textarea.setSelectionRange(nextPos, nextPos);
                    refresh();
                }
            }
        });

        refresh();
        return { refresh };
    };
})();
