# Rubik's Cube Solver — make.fun

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/cookie1122357/makefun-rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/cookie1122357/makefun-rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Kociemba two-phase solver for the [make.fun Rubik's Cube solver bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206). One program, `main.ts`, answers all 10 cubes of a set in a single run.

## How it works

- **Phase 1** searches (IDA*) for the subgroup `⟨U, D, R2, F2, L2, B2⟩` using the twist (2187), flip (2048) and slice (495) coordinates, with combined flip×slice and twist×slice pruning tables built at startup by BFS.
- **Phase 2** finishes inside the subgroup using corner-permutation (40320), UD-edge-permutation (40320) and slice-edge-permutation (24) coordinates, with combined pruning tables.
- **Budgeting is by node count, never by the clock**, so two runs on the same set answer byte for byte the same. Each cube first gets a solution of at most 21 moves inside a 12M-node budget (the search keeps the best it finds, so 20- and 19-move solutions show up when reachable), falling back to 22 moves if 21 is out of reach, and to a valid empty answer if even that fails — so the entry always passes.
- No dependencies, no network, no files outside `/input` and `/bot`. Node 22, built-in modules only.

## Results (practice set)

| | Score (0–1,000,000) | Mean moves |
|---|---|---|
| This solver | **649,939** | 20.2 |
| House baseline (two-phase 1.0.0) | ~572,893 | 22.0 |

On 30 further randomly generated cubes (same generator) it scored 663k–716k, always passing, in ~6 s wall for a set of 10 on this machine — well inside the 60 s budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt`, writes `/output/<id>/solution.txt` for each instance.

## License

MIT. The two-phase algorithm is Herbert Kociemba's; this implementation was written from scratch for this bounty.
