"""Educational simulation model routing, extraction, and validation."""

import re
from typing import Any, Optional
from pydantic import BaseModel, Field


class SimulationSchema(BaseModel):
    """Pydantic schema passed to provider.structured for AI simulation generation."""

    title: str
    model: str
    algorithm: str
    explanation: str
    array: Optional[list[int]] = Field(default=None)
    target: Optional[int] = Field(default=None)
    input_n: Optional[int] = Field(default=None)
    checkpoint_question: str

SUPPORTED_ALGORITHMS = {
    "sorting": ("bubble_sort", "selection_sort", "insertion_sort", "merge_sort", "quick_sort"),
    "searching": ("binary_search", "two_sum_sorted", "linear_search"),
    "recursion": ("factorial", "fibonacci", "binary_search_rec"),
    "data_structure": ("stack", "queue", "bst"),
    "graph": ("bfs", "dfs"),
}

ARRAY_EXTRACT_RE = re.compile(r"\[([^\]]+)\]")
TARGET_EXTRACT_RE = re.compile(r"(?:target|find|search(?:\s+for)?)\s*[=:]?\s*(-?\d+)", re.IGNORECASE)
INT_EXTRACT_RE = re.compile(r"-?\d+")


def _extract_array(prompt: str, default: list[int]) -> list[int]:
    match = ARRAY_EXTRACT_RE.search(prompt or "")
    if not match:
        return list(default)
    nums = [int(n) for n in INT_EXTRACT_RE.findall(match.group(1))]
    clamped = [max(-999, min(999, n)) for n in nums[:10]]
    return clamped if len(clamped) >= 2 else list(default)


def _extract_target(prompt: str, default: int) -> int:
    match = TARGET_EXTRACT_RE.search(prompt or "")
    if match:
        return max(-999, min(999, int(match.group(1))))
    return default


def _extract_n(prompt: str, default: int = 5) -> int:
    nums = [int(n) for n in INT_EXTRACT_RE.findall(prompt or "")]
    for n in nums:
        if 1 <= n <= 6:
            return n
    return default


def infer_simulation_model(prompt: str, hint: str | None = None) -> tuple[str, str]:
    """Select the closest educational simulation model and algorithm for a learner query."""
    lower = (prompt or "").lower()
    if any(k in lower for k in ("bfs", "breadth first", "breadth-first")):
        return "graph", "bfs"
    if any(k in lower for k in ("dfs", "depth first", "depth-first", "graph", "traversal", "shortest path", "adjacency")):
        return "graph", "dfs" if "dfs" in lower or "depth" in lower else "bfs"
    if any(k in lower for k in ("quick sort", "quicksort")):
        return "sorting", "quick_sort"
    if any(k in lower for k in ("merge sort", "mergesort")):
        return "sorting", "merge_sort"
    if any(k in lower for k in ("insertion sort", "insertion")):
        return "sorting", "insertion_sort"
    if any(k in lower for k in ("selection sort",)):
        return "sorting", "selection_sort"
    if any(k in lower for k in ("bubble sort", "sort", "sorting")):
        return "sorting", "bubble_sort"
    if any(k in lower for k in ("two pointer", "two-pointer", "two sum")):
        return "searching", "two_sum_sorted"
    if any(k in lower for k in ("binary search", "search", "mid", "bisect")):
        return "searching", "binary_search"
    if any(k in lower for k in ("fibonacci", "fib")):
        return "recursion", "fibonacci"
    if any(k in lower for k in ("recursion", "recursive", "factorial", "call stack", "stack frame")):
        return "recursion", "factorial"
    if any(k in lower for k in ("bst", "binary tree", "tree")):
        return "data_structure", "bst"
    if any(k in lower for k in ("queue", "fifo")):
        return "data_structure", "queue"
    if any(k in lower for k in ("stack", "lifo", "linked list", "data structure")):
        return "data_structure", "stack"
    if hint in SUPPORTED_ALGORITHMS:
        return hint, SUPPORTED_ALGORITHMS[hint][0]
    return "sorting", "quick_sort"


def build_fallback_simulation(prompt: str, model_hint: str | None = None) -> dict[str, Any]:
    """Build a deterministic, accurate educational simulation specification."""
    model, algorithm = infer_simulation_model(prompt, hint=model_hint)
    if model == "sorting":
        arr = _extract_array(prompt, [29, 10, 14, 37, 13, 22])
        titles = {
            "bubble_sort": "Bubble Sort Pass-by-Pass Simulation",
            "selection_sort": "Selection Sort Minimum Placement",
            "insertion_sort": "Insertion Sort Card-Shift Simulation",
            "merge_sort": "Merge Sort Divide & Conquer Simulation",
            "quick_sort": "Quick Sort Partition Simulation",
        }
        explanations = {
            "bubble_sort": "Adjacent pairs are compared and swapped when out of order, bubbling the largest element to the sorted suffix each pass. Time complexity is O(n^2) worst/average and O(1) space.",
            "selection_sort": "Each step selects the minimum element from the unsorted suffix and swaps it into place. Performs at most n-1 swaps in O(n^2) comparisons and O(1) space.",
            "insertion_sort": "Builds a sorted prefix one element at a time by shifting larger elements right. Runs in O(n) on nearly sorted arrays and O(n^2) worst case.",
            "merge_sort": "Divides the array recursively into halves and merges sorted runs in O(n log n) guaranteed time using O(n) auxiliary space.",
            "quick_sort": "Partitions elements around a pivot so smaller values move left and larger values move right, achieving O(n log n) average time.",
        }
        return {
            "title": titles[algorithm],
            "model": "sorting",
            "algorithm": algorithm,
            "explanation": explanations[algorithm],
            "array": arr,
            "target": None,
            "input_n": None,
            "checkpoint_question": "What happens to the time complexity if the input array is already sorted?",
            "source": "deterministic",
        }
    if model == "searching":
        raw_arr = _extract_array(prompt, [2, 5, 8, 12, 16, 23, 38, 56])
        arr = sorted(raw_arr)
        default_target = arr[min(len(arr) - 1, max(0, len(arr) // 2 + 1))]
        target = _extract_target(prompt, default_target)
        return {
            "title": "Binary Search Pointer Trace" if algorithm == "binary_search" else "Two-Pointer Pair Sum Simulation",
            "model": "searching",
            "algorithm": algorithm,
            "explanation": (
                "Repeatedly halves the search interval [low, high] by comparing mid against the target in O(log n) time."
                if algorithm == "binary_search"
                else "Moves left and right pointers inward on a sorted array to match a target sum in O(n) time and O(1) space."
            ),
            "array": arr,
            "target": target if algorithm != "two_sum_sorted" else (arr[1] + arr[-2]),
            "input_n": None,
            "checkpoint_question": "Why does binary search remain safe against integer overflow using mid = low + (high - low) // 2?",
            "source": "deterministic",
        }
    if model == "recursion":
        n_val = _extract_n(prompt, 4 if algorithm == "fibonacci" else 5)
        return {
            "title": "Recursion Call Stack Visualizer (" + algorithm.replace("_", " ").title() + ")",
            "model": "recursion",
            "algorithm": algorithm,
            "explanation": (
                "Visualizes each recursive frame pushed onto the call stack down to the base case, then unwound with return values."
            ),
            "array": [],
            "target": None,
            "input_n": min(5, n_val) if algorithm == "fibonacci" else n_val,
            "checkpoint_question": "What triggers StackOverflow / RecursionError if the base case is omitted or unreachable?",
            "source": "deterministic",
        }
    if model == "data_structure":
        arr = _extract_array(prompt, [40, 20, 60, 10, 30, 50, 70] if algorithm == "bst" else [12, 25, 38, 49])
        return {
            "title": "Interactive " + ("Binary Search Tree" if algorithm == "bst" else algorithm.upper()) + " Simulator",
            "model": "data_structure",
            "algorithm": algorithm,
            "explanation": (
                "Binary Search Trees place smaller keys left and larger keys right, enabling O(h) search and sorted inorder traversal."
                if algorithm == "bst"
                else ("Stacks follow LIFO (Last-In, First-Out) in O(1) push/pop." if algorithm == "stack" else "Queues follow FIFO (First-In, First-Out) in O(1) enqueue/dequeue.")
            ),
            "array": arr,
            "target": None,
            "input_n": None,
            "checkpoint_question": "How does pointer/index update order prevent losing references during insertion or removal?",
            "source": "deterministic",
        }
    return {
        "title": "Graph " + algorithm.upper() + " Traversal Simulator",
        "model": "graph",
        "algorithm": algorithm,
        "explanation": (
            "Breadth-First Search explores neighbors level-by-level using a FIFO queue, finding shortest unweighted paths in O(V + E)."
            if algorithm == "bfs"
            else "Depth-First Search explores deep along each branch before backtracking using a stack/recursion in O(V + E)."
        ),
        "array": [],
        "target": None,
        "input_n": None,
        "checkpoint_question": "Why must we mark a node visited when enqueueing in BFS rather than waiting until pop?",
        "source": "deterministic",
    }


def normalize_simulation_spec(raw: dict[str, Any], prompt: str, model_hint: str | None = None) -> dict[str, Any]:
    """Validate and bound LLM-generated simulation specs against supported models."""
    fallback = build_fallback_simulation(prompt, model_hint=model_hint)
    if not isinstance(raw, dict):
        return fallback
    model = raw.get("model") if raw.get("model") in SUPPORTED_ALGORITHMS else fallback["model"]
    alg = raw.get("algorithm")
    if alg not in SUPPORTED_ALGORITHMS[model]:
        alg = SUPPORTED_ALGORITHMS[model][0]
    raw_arr = raw.get("array")
    arr = fallback["array"]
    if isinstance(raw_arr, list):
        clean_nums = []
        for item in raw_arr[:10]:
            if isinstance(item, (int, float)) and not isinstance(item, bool):
                clean_nums.append(max(-999, min(999, int(item))))
        if len(clean_nums) >= 2:
            arr = sorted(clean_nums) if model == "searching" else clean_nums
    target = fallback["target"]
    if isinstance(raw.get("target"), (int, float)) and not isinstance(raw.get("target"), bool):
        target = max(-999, min(999, int(raw["target"])))
    elif model == "searching" and arr:
        target = arr[min(len(arr) - 1, len(arr) // 2)]
    input_n = fallback["input_n"]
    if isinstance(raw.get("input_n"), (int, float)) and not isinstance(raw.get("input_n"), bool):
        input_n = max(1, min(6, int(raw["input_n"])))
        if alg == "fibonacci":
            input_n = min(5, input_n)
    title = str(raw.get("title") or fallback["title"]).strip()[:120] or fallback["title"]
    explanation = str(raw.get("explanation") or fallback["explanation"]).strip()[:600] or fallback["explanation"]
    checkpoint = str(raw.get("checkpoint_question") or fallback["checkpoint_question"]).strip()[:240] or fallback["checkpoint_question"]
    return {
        "title": title,
        "model": model,
        "algorithm": alg,
        "explanation": explanation,
        "array": arr,
        "target": target,
        "input_n": input_n,
        "checkpoint_question": checkpoint,
        "source": "ai",
    }
