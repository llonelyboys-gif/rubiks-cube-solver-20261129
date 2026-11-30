# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/llonelyboys-gif/rubiks-cube-solver-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/llonelyboys-gif/rubiks-cube-solver-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Kociemba two-phase Rubik's Cube solver written from scratch in TypeScript
(Node 22, no dependencies), built for the
[Make.fun bounty rubiks-cube-solver-01-run-20261129](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).

## How it works

- **Cube model**: cubie representation (corner/edge permutation + orientation),
  with the 18 quarter/half/counter-quarter turns composed from the six basic
  face turns.
- **Phase 1** (reach subgroup H: all corners/edges oriented, UD-slice edges in
  the slice): IDA* over the joint (flip, twist) coordinate and the joint
  (slice, flip) coordinate, both pruned by BFS tables built at startup from
  the solved state.
- **Phase 2** (solve inside H, using only U/D quarter turns and R/L/F/B half
  turns): IDA* over the joint (corner perm, slice perm) and (edge perm, slice
  perm) coordinates, again with BFS pruning tables built at startup.
- **Search budget**: node-count based only — the program never reads the wall
  clock, so two runs on the same input produce byte-identical output.
- **Verification**: every solution is replayed onto the scramble and checked
  to return the cube to solved before it is written.

## Usage

The grader runs `node main.ts` with `/input/<id>/cube.txt` (a 54-letter
facelet string in Kociemba order) and reads `/output/<id>/solution.txt`
(moves whitespace-separated, half-turn metric). The input/output directories
can be overridden with `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`.

```sh
MAKEFUN_INPUT_DIR=./input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

## Results (practice set)

| cube | moves | par |
| ---- | ----- | --- |
| i001 | 16 | 14 |
| i002 | 20 | 15 |
| i003 | 20 | 14 |
| i004 | 20 | 14 |
| i005 | 19 | 16 |
| i006 | 20 | 14 |
| i007 | 20 | 14 |
| i008 | 19 | 15 |
| i009 | 20 | 16 |
| i010 | 20 | 15 |

Average **19.4 moves** (min 15, max 20 on the practice set; 19.4 average over
20 additional random 16–18-move scrambles, max 21). Official scorer on the
practice set: **665,843 / 1,000,000** (10/10 answered), vs the house baseline
two-phase 1.0.0 at 564,967. Determinism verified: two runs byte-identical.
Total init + solve ≈ 29 s on the practice set (limit 60 s).

## License

MIT — see [LICENSE](LICENSE).
