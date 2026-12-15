"""Validate community and built-in DSA problems in curriculum/dsa-track.json."""

from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.dsa import DEFAULT_DSA_PATH, load_dsa_problems


def validate_dsa_track(path: Path = DEFAULT_DSA_PATH) -> int:
    """Validate DSA catalog schema and run all Python reference solutions against their test cases."""
    problems = load_dsa_problems(path)
    total_cases = 0
    for problem in problems:
        for idx, case in enumerate(problem["test_cases"]):
            total_cases += 1
            proc = subprocess.run(
                [sys.executable, "-c", problem["reference_solution"]],
                input=case["input"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"DSA problem {problem['slug']!r} test case #{idx + 1} crashed cleanly with stderr: {proc.stderr.strip()}"
                )
            actual = proc.stdout.strip()
            expected = case["expected_output"].strip()
            if actual != expected:
                raise RuntimeError(
                    f"DSA problem {problem['slug']!r} test case #{idx + 1} failed: expected {expected!r}, got {actual!r}"
                )
    print(f"Validated {len(problems)} DSA problems ({total_cases} reference test cases passed).")
    return len(problems)


if __name__ == "__main__":
    validate_dsa_track()
