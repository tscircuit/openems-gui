import { type FillMeshOptions, computeFilledMesh } from "./compute-filled-mesh";

export { type LineSpec, mergeLines } from "./merge-lines";
export { minCell } from "./min-cell";

export const fillMesh = (
	...args:
		| [options: FillMeshOptions]
		| [fixed: number[], maxCell: (x: number) => number, ratio?: number]
): number[] =>
	Array.isArray(args[0])
		? computeFilledMesh({
				fixed: args[0],
				maxCell: args[1]!,
				ratio: args[2],
			})
		: computeFilledMesh(args[0]);
