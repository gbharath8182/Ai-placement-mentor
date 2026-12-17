(function () {
    const SVG_NS = "http://www.w3.org/2000/svg";

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function svgEl(tag, attrs = {}) {
        const node = document.createElementNS(SVG_NS, tag);
        Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)));
        return node;
    }

    function cloneArr(arr) {
        return arr.slice();
    }

    function buildSortingSteps(algorithm, initial) {
        const a = cloneArr(initial && initial.length >= 2 ? initial : [29, 10, 14, 37, 13, 22]);
        const n = a.length;
        const steps = [{ arr: cloneArr(a), active: [], sorted: [], pivot: -1, comparisons: 0, swaps: 0, note: `Initial array (${n} items)` }];
        let comparisons = 0;
        let swaps = 0;
        const push = (active = [], sorted = [], pivot = -1, note = "") => {
            if (steps.length >= 160) return;
            steps.push({ arr: cloneArr(a), active: [...active], sorted: [...sorted], pivot, comparisons, swaps, note });
        };

        if (algorithm === "bubble_sort") {
            const done = new Set();
            for (let i = 0; i < n - 1; i += 1) {
                for (let j = 0; j < n - 1 - i; j += 1) {
                    comparisons += 1;
                    push([j, j + 1], [...done], -1, `Compare index ${j} (${a[j]}) and ${j + 1} (${a[j + 1]})`);
                    if (a[j] > a[j + 1]) {
                        [a[j], a[j + 1]] = [a[j + 1], a[j]];
                        swaps += 1;
                        push([j, j + 1], [...done], -1, `Swap ${a[j + 1]} and ${a[j]}`);
                    }
                }
                done.add(n - 1 - i);
            }
            push([], Array.from({ length: n }, (_, idx) => idx), -1, "Bubble sort complete.");
            return steps;
        }

        if (algorithm === "selection_sort") {
            const done = [];
            for (let i = 0; i < n - 1; i += 1) {
                let minIdx = i;
                for (let j = i + 1; j < n; j += 1) {
                    comparisons += 1;
                    push([minIdx, j], done, i, `Scan index ${j} (${a[j]}) vs current min ${a[minIdx]}`);
                    if (a[j] < a[minIdx]) minIdx = j;
                }
                if (minIdx !== i) {
                    [a[i], a[minIdx]] = [a[minIdx], a[i]];
                    swaps += 1;
                    push([i, minIdx], done, -1, `Place min ${a[i]} at index ${i}`);
                }
                done.push(i);
            }
            push([], Array.from({ length: n }, (_, idx) => idx), -1, "Selection sort complete.");
            return steps;
        }

        if (algorithm === "insertion_sort") {
            for (let i = 1; i < n; i += 1) {
                const key = a[i];
                let j = i - 1;
                push([i], Array.from({ length: i }, (_, idx) => idx), i, `Pick key = ${key} at index ${i}`);
                while (j >= 0 && a[j] > key) {
                    comparisons += 1;
                    a[j + 1] = a[j];
                    swaps += 1;
                    push([j, j + 1], Array.from({ length: i }, (_, idx) => idx), -1, `Shift ${a[j]} right to index ${j + 1}`);
                    j -= 1;
                }
                if (j >= 0) comparisons += 1;
                a[j + 1] = key;
                push([j + 1], Array.from({ length: i + 1 }, (_, idx) => idx), -1, `Insert ${key} at index ${j + 1}`);
            }
            push([], Array.from({ length: n }, (_, idx) => idx), -1, "Insertion sort complete.");
            return steps;
        }

        if (algorithm === "merge_sort") {
            function mergeSort(l, r) {
                if (l >= r) return;
                const m = Math.floor((l + r) / 2);
                mergeSort(l, m);
                mergeSort(m + 1, r);
                const left = a.slice(l, m + 1);
                const right = a.slice(m + 1, r + 1);
                let i = 0, j = 0, k = l;
                while (i < left.length && j < right.length) {
                    comparisons += 1;
                    if (left[i] <= right[j]) {
                        a[k] = left[i++];
                    } else {
                        a[k] = right[j++];
                    }
                    swaps += 1;
                    push([k], [], -1, `Merge value ${a[k]} into position ${k} [${l}..${r}]`);
                    k += 1;
                }
                while (i < left.length) { a[k] = left[i++]; swaps += 1; push([k], [], -1, `Copy remaining left ${a[k]} -> ${k}`); k += 1; }
                while (j < right.length) { a[k] = right[j++]; swaps += 1; push([k], [], -1, `Copy remaining right ${a[k]} -> ${k}`); k += 1; }
            }
            mergeSort(0, n - 1);
            push([], Array.from({ length: n }, (_, idx) => idx), -1, "Merge sort complete.");
            return steps;
        }

        // quick_sort default
        const sortedSet = new Set();
        function quickSort(lo, hi) {
            if (lo > hi) return;
            if (lo === hi) {
                sortedSet.add(lo);
                push([lo], [...sortedSet], lo, `Single element at index ${lo} settled`);
                return;
            }
            const pivot = a[hi];
            let i = lo;
            push([hi], [...sortedSet], hi, `Choose pivot ${pivot} at index ${hi}`);
            for (let j = lo; j < hi; j += 1) {
                comparisons += 1;
                push([i, j], [...sortedSet], hi, `Compare ${a[j]} against pivot ${pivot}`);
                if (a[j] < pivot) {
                    if (i !== j) {
                        [a[i], a[j]] = [a[j], a[i]];
                        swaps += 1;
                        push([i, j], [...sortedSet], hi, `Move ${a[i]} left of pivot`);
                    }
                    i += 1;
                }
            }
            [a[i], a[hi]] = [a[hi], a[i]];
            swaps += 1;
            sortedSet.add(i);
            push([i], [...sortedSet], i, `Pivot ${pivot} locked at final index ${i}`);
            quickSort(lo, i - 1);
            quickSort(i + 1, hi);
        }
        quickSort(0, n - 1);
        push([], Array.from({ length: n }, (_, idx) => idx), -1, "Quick sort complete.");
        return steps;
    }

    function buildSearchingSteps(algorithm, initial, rawTarget) {
        const arr = cloneArr(initial && initial.length >= 2 ? initial : [2, 5, 8, 12, 16, 23, 38, 56]);
        if (algorithm !== "linear_search") arr.sort((x, y) => x - y);
        const target = typeof rawTarget === "number" ? rawTarget : (algorithm === "two_sum_sorted" ? arr[0] + arr[arr.length - 1] : arr[Math.min(arr.length - 1, Math.floor(arr.length / 2) + 1)]);
        const steps = [];

        if (algorithm === "two_sum_sorted") {
            let l = 0, r = arr.length - 1;
            steps.push({ arr, pointers: { L: l, R: r }, found: [], note: `Find pair summing to target ${target} with two pointers` });
            while (l < r) {
                const sum = arr[l] + arr[r];
                if (sum === target) {
                    steps.push({ arr, pointers: { L: l, R: r }, found: [l, r], note: `Found ${arr[l]} + ${arr[r]} == ${target} at indices (${l}, ${r})` });
                    return steps;
                }
                if (sum < target) {
                    steps.push({ arr, pointers: { L: l, R: r }, found: [], note: `${arr[l]} + ${arr[r]} = ${sum} < ${target}: advance Left pointer` });
                    l += 1;
                } else {
                    steps.push({ arr, pointers: { L: l, R: r }, found: [], note: `${arr[l]} + ${arr[r]} = ${sum} > ${target}: move Right pointer left` });
                    r -= 1;
                }
            }
            steps.push({ arr, pointers: {}, found: [], note: `No pair summed to ${target}` });
            return steps;
        }

        if (algorithm === "linear_search") {
            for (let i = 0; i < arr.length; i += 1) {
                const match = arr[i] === target;
                steps.push({ arr, pointers: { idx: i }, found: match ? [i] : [], note: match ? `Found ${target} at index ${i}` : `Index ${i}: ${arr[i]} != ${target}` });
                if (match) return steps;
            }
            steps.push({ arr, pointers: {}, found: [], note: `${target} not found in array` });
            return steps;
        }

        let lo = 0, hi = arr.length - 1;
        steps.push({ arr, pointers: { L: lo, H: hi }, found: [], note: `Binary Search for target = ${target}` });
        while (lo <= hi) {
            const mid = lo + Math.floor((hi - lo) / 2);
            if (arr[mid] === target) {
                steps.push({ arr, pointers: { L: lo, M: mid, H: hi }, found: [mid], note: `Found ${target} at mid = ${mid}!` });
                return steps;
            }
            if (arr[mid] < target) {
                steps.push({ arr, pointers: { L: lo, M: mid, H: hi }, found: [], note: `arr[${mid}] = ${arr[mid]} < ${target}: discard left half, L = ${mid + 1}` });
                lo = mid + 1;
            } else {
                steps.push({ arr, pointers: { L: lo, M: mid, H: hi }, found: [], note: `arr[${mid}] = ${arr[mid]} > ${target}: discard right half, H = ${mid - 1}` });
                hi = mid - 1;
            }
        }
        steps.push({ arr, pointers: {}, found: [], note: `${target} not present in array.` });
        return steps;
    }

    function buildRecursionSteps(algorithm, inputN) {
        const n = Math.max(1, Math.min(6, Number(inputN) || 4));
        const steps = [];
        const stack = [];
        const pushStep = note => {
            if (steps.length < 140) steps.push({ frames: stack.map(f => ({ ...f })), note });
        };

        if (algorithm === "fibonacci") {
            const cap = Math.min(5, n);
            function fib(k) {
                const frame = { label: `fib(${k})`, status: "active", result: "?" };
                stack.push(frame);
                pushStep(`Call fib(${k}) — push stack frame`);
                if (k <= 1) {
                    frame.status = "base";
                    frame.result = String(k);
                    pushStep(`Base case: fib(${k}) returns ${k}`);
                    stack.pop();
                    return k;
                }
                const a = fib(k - 1);
                const b = fib(k - 2);
                const val = a + b;
                frame.status = "returning";
                frame.result = `${a} + ${b} = ${val}`;
                pushStep(`Unwind fib(${k}): ${a} + ${b} = ${val}`);
                stack.pop();
                return val;
            }
            fib(cap);
            return steps;
        }

        if (algorithm === "binary_search_rec") {
            const arr = [4, 9, 15, 22, 31, 44];
            const target = 31;
            function bsr(lo, hi) {
                const mid = lo + Math.floor((hi - lo) / 2);
                const frame = { label: `search(${lo}, ${hi}) mid=${mid}`, status: "active", result: "?" };
                stack.push(frame);
                pushStep(`Call binary_search(${lo}, ${hi}), check arr[${mid}]=${arr[mid]}`);
                if (arr[mid] === target) {
                    frame.status = "base";
                    frame.result = `idx ${mid}`;
                    pushStep(`Base hit: arr[${mid}] == ${target}, return ${mid}`);
                    stack.pop();
                    return mid;
                }
                const res = arr[mid] < target ? bsr(mid + 1, hi) : bsr(lo, mid - 1);
                frame.status = "returning";
                frame.result = `idx ${res}`;
                pushStep(`Return ${res} from frame (${lo}, ${hi})`);
                stack.pop();
                return res;
            }
            bsr(0, arr.length - 1);
            return steps;
        }

        function fact(k) {
            const frame = { label: `fact(${k})`, status: "active", result: "?" };
            stack.push(frame);
            pushStep(`Call fact(${k}) — push frame`);
            if (k <= 1) {
                frame.status = "base";
                frame.result = "1";
                pushStep(`Base case: fact(${k}) returns 1`);
                stack.pop();
                return 1;
            }
            const sub = fact(k - 1);
            const val = k * sub;
            frame.status = "returning";
            frame.result = `${k} * ${sub} = ${val}`;
            pushStep(`Unwind fact(${k}): return ${val}`);
            stack.pop();
            return val;
        }
        fact(n);
        return steps;
    }

    function buildDSSteps(algorithm, initial) {
        const vals = (initial && initial.length ? initial : [40, 20, 60, 10, 30, 50, 70]).slice(0, 9);
        const steps = [];
        if (algorithm === "bst") {
            let root = null;
            function cloneTree(node) {
                return node ? { val: node.val, left: cloneTree(node.left), right: cloneTree(node.right) } : null;
            }
            vals.forEach(val => {
                if (!root) {
                    root = { val, left: null, right: null };
                    steps.push({ tree: cloneTree(root), highlight: val, path: [val], note: `Insert ${val} as BST root` });
                    return;
                }
                let cur = root;
                const path = [];
                while (cur) {
                    path.push(cur.val);
                    if (val < cur.val) {
                        if (!cur.left) { cur.left = { val, left: null, right: null }; path.push(val); break; }
                        cur = cur.left;
                    } else {
                        if (!cur.right) { cur.right = { val, left: null, right: null }; path.push(val); break; }
                        cur = cur.right;
                    }
                }
                steps.push({ tree: cloneTree(root), highlight: val, path, note: `Insert ${val} following path ${path.join(" -> ")}` });
            });
            return steps;
        }
        const items = [];
        vals.slice(0, 6).forEach(val => {
            items.push(val);
            steps.push({ linear: items.slice(), op: algorithm === "queue" ? "enqueue" : "push", highlight: val, note: `${algorithm === "queue" ? "Enqueue" : "Push"} ${val}` });
        });
        for (let k = 0; k < 2 && items.length; k += 1) {
            const removed = algorithm === "queue" ? items.shift() : items.pop();
            steps.push({ linear: items.slice(), op: algorithm === "queue" ? "dequeue" : "pop", highlight: removed, note: `${algorithm === "queue" ? "Dequeue front" : "Pop top"} -> ${removed}` });
        }
        return steps;
    }

    function buildGraphSteps(algorithm) {
        const nodes = [
            { id: 0, x: 160, y: 36 },
            { id: 1, x: 80, y: 105 },
            { id: 2, x: 240, y: 105 },
            { id: 3, x: 40, y: 185 },
            { id: 4, x: 120, y: 185 },
            { id: 5, x: 200, y: 185 },
            { id: 6, x: 280, y: 185 },
        ];
        const edges = [[0, 1], [0, 2], [1, 3], [1, 4], [2, 5], [2, 6], [4, 5]];
        const adj = Array.from({ length: nodes.length }, () => []);
        edges.forEach(([u, v]) => { adj[u].push(v); adj[v].push(u); });

        const steps = [];
        const visited = new Set();
        const order = [];
        if (algorithm === "dfs") {
            function dfs(u) {
                visited.add(u);
                order.push(u);
                steps.push({ nodes, edges, active: u, visited: [...visited], frontier: [], order: [...order], note: `DFS visit node ${u}` });
                adj[u].forEach(v => {
                    if (!visited.has(v)) dfs(v);
                });
            }
            dfs(0);
            return steps;
        }
        const queue = [0];
        visited.add(0);
        steps.push({ nodes, edges, active: 0, visited: [0], frontier: [0], order: [], note: "BFS start: enqueue node 0" });
        while (queue.length) {
            const u = queue.shift();
            order.push(u);
            steps.push({ nodes, edges, active: u, visited: [...visited], frontier: [...queue], order: [...order], note: `Pop ${u} from queue; explore neighbors [${adj[u].join(", ")}]` });
            adj[u].forEach(v => {
                if (!visited.has(v)) {
                    visited.add(v);
                    queue.push(v);
                    steps.push({ nodes, edges, active: u, visited: [...visited], frontier: [...queue], order: [...order], note: `Mark ${v} visited & enqueue (queue: [${queue.join(", ")}])` });
                }
            });
        }
        return steps;
    }

    function createStudio(container, specInput, onAskTutor) {
        if (!container) return;
        let spec = { ...specInput };
        let stepIndex = 0;
        let timer = null;
        let steps = [];

        function recomputeSteps() {
            stopTimer();
            stepIndex = 0;
            if (spec.model === "sorting") steps = buildSortingSteps(spec.algorithm, spec.array);
            else if (spec.model === "searching") steps = buildSearchingSteps(spec.algorithm, spec.array, spec.target);
            else if (spec.model === "recursion") steps = buildRecursionSteps(spec.algorithm, spec.input_n);
            else if (spec.model === "data_structure") steps = buildDSSteps(spec.algorithm, spec.array);
            else steps = buildGraphSteps(spec.algorithm);
        }

        function stopTimer() {
            if (timer) {
                clearInterval(timer);
                timer = null;
                playBtn.textContent = "Play";
            }
        }

        container.replaceChildren();
        const header = el("div", "sim-header");
        const title = el("h3", "sim-title", spec.title || "Algorithm Simulation");
        const meta = el("span", "sim-badge", `${spec.model} · ${spec.algorithm}`);
        header.append(title, meta);

        const desc = el("p", "sim-explanation", spec.explanation || "");
        const customRow = el("div", "sim-custom-row");
        const customInput = el("input", "sim-custom-input");
        customInput.type = "text";
        customInput.placeholder = spec.model === "recursion" ? "n (1-6)" : "Array e.g. 14, 3, 27, 9, 18";
        customInput.value = spec.model === "recursion" ? String(spec.input_n || 4) : (spec.array || []).join(", ");
        const applyBtn = el("button", "btn-chip", "Apply Input");
        applyBtn.type = "button";
        customRow.append(customInput, applyBtn);
        if (spec.model === "graph") customRow.hidden = true;

        const stage = el("div", "sim-stage");
        const noteBox = el("div", "sim-step-note", "");
        const controls = el("div", "sim-controls");
        const prevBtn = el("button", "btn-chip", "Prev");
        const playBtn = el("button", "btn-chip", "Play");
        const nextBtn = el("button", "btn-chip", "Next");
        const resetBtn = el("button", "btn-chip", "Reset");
        const stepCounter = el("span", "sim-counter", "0 / 0");
        [prevBtn, playBtn, nextBtn, resetBtn].forEach(b => { b.type = "button"; });
        controls.append(prevBtn, playBtn, nextBtn, resetBtn, stepCounter);

        const footer = el("div", "sim-checkpoint");
        const cpLabel = el("p", "", `Checkpoint: ${spec.checkpoint_question || "Observe how state changes each step."}`);
        footer.appendChild(cpLabel);
        if (typeof onAskTutor === "function") {
            const askBtn = el("button", "btn-chip", "Discuss in Chat");
            askBtn.type = "button";
            askBtn.addEventListener("click", () => {
                onAskTutor(`In the ${spec.title} simulation (${spec.algorithm}), help me reason through this question: ${spec.checkpoint_question || spec.explanation}`);
            });
            footer.appendChild(askBtn);
        }

        container.append(header, desc, customRow, stage, noteBox, controls, footer);

        function renderStep() {
            if (!steps.length) return;
            const st = steps[stepIndex];
            stepCounter.textContent = `Step ${stepIndex + 1} / ${steps.length}`;
            noteBox.textContent = st.note || "";
            stage.replaceChildren();

            if (spec.model === "sorting") {
                const maxVal = Math.max(1, ...st.arr.map(v => Math.abs(v)));
                const barsWrap = el("div", "sim-bars");
                st.arr.forEach((val, idx) => {
                    const col = el("div", "sim-bar-col");
                    const bar = el("div", "sim-bar");
                    bar.style.height = `${Math.max(18, Math.round((Math.abs(val) / maxVal) * 120))}px`;
                    if (st.sorted.includes(idx)) bar.classList.add("is-sorted");
                    if (idx === st.pivot) bar.classList.add("is-pivot");
                    if (st.active.includes(idx)) bar.classList.add("is-active");
                    col.append(bar, el("span", "sim-bar-val", String(val)));
                    barsWrap.appendChild(col);
                });
                const metrics = el("div", "sim-metrics", `Comparisons: ${st.comparisons}  ·  Moves/Swaps: ${st.swaps}`);
                stage.append(barsWrap, metrics);
                return;
            }

            if (spec.model === "searching") {
                const row = el("div", "sim-cells");
                st.arr.forEach((val, idx) => {
                    const cell = el("div", "sim-cell");
                    if (st.found.includes(idx)) cell.classList.add("is-found");
                    const tags = Object.entries(st.pointers || {}).filter(([, pIdx]) => pIdx === idx).map(([name]) => name);
                    if (tags.length) cell.classList.add("is-pointed");
                    cell.append(
                        el("span", "sim-ptr", tags.join("/") || "\u00a0"),
                        el("strong", "", String(val)),
                        el("small", "", `[${idx}]`)
                    );
                    row.appendChild(cell);
                });
                stage.appendChild(row);
                return;
            }

            if (spec.model === "recursion") {
                const stackBox = el("div", "sim-stack");
                if (!st.frames.length) {
                    stackBox.appendChild(el("p", "sim-empty", "Call stack empty."));
                } else {
                    st.frames.slice().reverse().forEach(frame => {
                        const card = el("div", `sim-frame is-${frame.status}`);
                        card.append(el("strong", "", frame.label), el("span", "", `=> ${frame.result}`));
                        stackBox.appendChild(card);
                    });
                }
                stage.appendChild(stackBox);
                return;
            }

            if (spec.model === "data_structure") {
                if (spec.algorithm === "bst" && st.tree) {
                    const svg = svgEl("svg", { viewBox: "0 0 320 210", class: "sim-svg" });
                    function drawNode(node, x, y, dx) {
                        if (!node) return;
                        if (node.left) {
                            svg.appendChild(svgEl("line", { x1: x, y1: y, x2: x - dx, y2: y + 48, class: "sim-edge" }));
                            drawNode(node.left, x - dx, y + 48, Math.max(22, dx / 2));
                        }
                        if (node.right) {
                            svg.appendChild(svgEl("line", { x1: x, y1: y, x2: x + dx, y2: y + 48, class: "sim-edge" }));
                            drawNode(node.right, x + dx, y + 48, Math.max(22, dx / 2));
                        }
                        const onPath = (st.path || []).includes(node.val);
                        const cls = node.val === st.highlight ? "sim-node is-active" : (onPath ? "sim-node is-visited" : "sim-node");
                        svg.appendChild(svgEl("circle", { cx: x, cy: y, r: 15, class: cls }));
                        const label = svgEl("text", { x, y: y + 4, "text-anchor": "middle", class: "sim-node-label" });
                        label.textContent = String(node.val);
                        svg.appendChild(label);
                    }
                    drawNode(st.tree, 160, 26, 70);
                    stage.appendChild(svg);
                    return;
                }
                const row = el("div", "sim-cells");
                (st.linear || []).forEach((val, idx) => {
                    const cell = el("div", "sim-cell");
                    if (val === st.highlight) cell.classList.add("is-pointed");
                    const tag = spec.algorithm === "queue"
                        ? (idx === 0 ? "FRONT" : idx === st.linear.length - 1 ? "REAR" : "\u00a0")
                        : (idx === st.linear.length - 1 ? "TOP" : "\u00a0");
                    cell.append(el("span", "sim-ptr", tag), el("strong", "", String(val)), el("small", "", `[${idx}]`));
                    row.appendChild(cell);
                });
                stage.appendChild(row);
                return;
            }

            // graph
            const svg = svgEl("svg", { viewBox: "0 0 320 220", class: "sim-svg" });
            st.edges.forEach(([u, v]) => {
                const a = st.nodes[u];
                const b = st.nodes[v];
                svg.appendChild(svgEl("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "sim-edge" }));
            });
            st.nodes.forEach(node => {
                const isActive = node.id === st.active;
                const isVisited = st.visited.includes(node.id);
                const cls = isActive ? "sim-node is-active" : (isVisited ? "sim-node is-visited" : "sim-node");
                svg.appendChild(svgEl("circle", { cx: node.x, cy: node.y, r: 16, class: cls }));
                const label = svgEl("text", { x: node.x, y: node.y + 4, "text-anchor": "middle", class: "sim-node-label" });
                label.textContent = String(node.id);
                svg.appendChild(label);
            });
            stage.append(svg, el("div", "sim-metrics", `Order: [${(st.order || []).join(" -> ")}]`));
        }

        prevBtn.addEventListener("click", () => { stopTimer(); if (stepIndex > 0) { stepIndex -= 1; renderStep(); } });
        nextBtn.addEventListener("click", () => { stopTimer(); if (stepIndex < steps.length - 1) { stepIndex += 1; renderStep(); } });
        resetBtn.addEventListener("click", () => { stopTimer(); stepIndex = 0; renderStep(); });
        playBtn.addEventListener("click", () => {
            if (timer) { stopTimer(); return; }
            if (stepIndex >= steps.length - 1) stepIndex = 0;
            playBtn.textContent = "Pause";
            timer = setInterval(() => {
                if (stepIndex >= steps.length - 1) { stopTimer(); return; }
                stepIndex += 1;
                renderStep();
            }, 650);
        });
        applyBtn.addEventListener("click", () => {
            const raw = customInput.value;
            if (spec.model === "recursion") {
                spec.input_n = Math.max(1, Math.min(6, parseInt(raw, 10) || 4));
            } else {
                const parsed = raw.split(/[,\s]+/).map(s => parseInt(s, 10)).filter(n => !Number.isNaN(n)).slice(0, 10);
                if (parsed.length >= 2) spec.array = parsed;
            }
            recomputeSteps();
            renderStep();
        });

        recomputeSteps();
        renderStep();
    }

    function createTraceDebugger(container, payload = {}) {
        if (!container) return;
        const steps = Array.isArray(payload.steps) ? payload.steps : [];
        const lines = String(payload.sourceCode || "").split(/\r?\n/);
        container.replaceChildren();

        const card = el("div", "sim-trace-card");
        const head = el("div", "sim-card-head");
        const title = el("h3", "", "Python Execution Tracer (sys.settrace)");
        const meta = el("span", "sim-badge", payload.truncated ? "Capped at 200 steps" : `${steps.length} steps`);
        head.append(title, meta);

        if (!steps.length) {
            card.append(head, el("p", "muted-text", payload.stderr ? `Error: ${payload.stderr}` : "No execution steps captured."));
            container.appendChild(card);
            return;
        }

        let idx = 0;
        let playTimer = null;
        const controls = el("div", "sim-controls");
        const prevBtn = el("button", "btn-chip", "Prev");
        const playBtn = el("button", "btn-primary", "Play");
        const nextBtn = el("button", "btn-chip", "Next");
        const resetBtn = el("button", "btn-chip", "Reset");
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = "0";
        slider.max = String(Math.max(0, steps.length - 1));
        slider.value = "0";
        slider.style.flex = "1";
        slider.setAttribute("aria-label", "Execution step slider");
        const stepLabel = el("span", "sim-step-label");
        controls.append(prevBtn, playBtn, nextBtn, resetBtn, slider, stepLabel);

        const grid = el("div", "sim-trace-grid");
        const codePane = el("div", "sim-trace-code");
        const lineNodes = lines.map((lineText, i) => {
            const row = el("div", "sim-trace-line");
            const num = el("span", "sim-trace-num", String(i + 1));
            const txt = el("code", "", lineText || " ");
            row.append(num, txt);
            codePane.appendChild(row);
            return row;
        });

        const statePane = el("div", "sim-trace-state");
        const frameTitle = el("strong", "", "Frame & Locals");
        const varsBox = el("div", "sim-trace-vars");
        const outBox = el("pre", "sim-trace-out");
        statePane.append(frameTitle, varsBox, outBox);
        grid.append(codePane, statePane);

        function stopPlay() {
            if (playTimer) {
                clearInterval(playTimer);
                playTimer = null;
            }
            playBtn.textContent = "Play";
        }

        function render() {
            const st = steps[idx];
            slider.value = String(idx);
            prevBtn.disabled = idx <= 0;
            nextBtn.disabled = idx >= steps.length - 1;
            stepLabel.textContent = `Step ${idx + 1} / ${steps.length} · Line ${st.line} (${st.func})`;
            lineNodes.forEach((row, i) => row.classList.toggle("is-current", i + 1 === st.line));
            frameTitle.textContent = `Call Depth ${st.depth} · ${st.func}() · ${st.event}`;
            varsBox.replaceChildren();
            const entries = Object.entries(st.locals || {});
            if (!entries.length) {
                varsBox.appendChild(el("p", "muted-text", "(no local variables in scope yet)"));
            } else {
                entries.forEach(([k, v]) => {
                    const row = el("div", "sim-trace-var-row");
                    row.append(el("code", "", k), el("span", "", v));
                    varsBox.appendChild(row);
                });
            }
            const errSuffix = payload.stderr && idx === steps.length - 1 ? `\nStderr:\n${payload.stderr}` : "";
            outBox.textContent = `Stdout:\n${st.stdout || payload.stdout || "(empty)"}${errSuffix}`;
        }

        prevBtn.addEventListener("click", () => { stopPlay(); if (idx > 0) { idx -= 1; render(); } });
        nextBtn.addEventListener("click", () => { stopPlay(); if (idx < steps.length - 1) { idx += 1; render(); } });
        resetBtn.addEventListener("click", () => { stopPlay(); idx = 0; render(); });
        slider.addEventListener("input", () => { stopPlay(); idx = Number(slider.value) || 0; render(); });
        playBtn.addEventListener("click", () => {
            if (playTimer) { stopPlay(); return; }
            if (idx >= steps.length - 1) idx = 0;
            playBtn.textContent = "Pause";
            playTimer = setInterval(() => {
                if (idx >= steps.length - 1) { stopPlay(); return; }
                idx += 1;
                render();
            }, 450);
        });

        card.append(head, controls, grid);
        container.appendChild(card);
        render();
    }

    window.SimulationStudio = {
        createStudio,
        createTraceDebugger,
        buildSortingSteps,
        buildSearchingSteps,
        buildRecursionSteps,
        buildDSSteps,
        buildGraphSteps,
    };
})();
