import { fillGap } from "./fill-gap";

export interface FillMeshOptions {
	fixed: number[];
	maxCell: (x: number) => number;
	ratio?: number;
}

export const computeFilledMesh = ({
	fixed,
	maxCell,
	ratio = 1.4,
}: FillMeshOptions): number[] => {
	const sorted = [...fixed].sort((a, b) => a - b);
	const lines: number[] = [];
	for (const x of sorted) {
		if (!Number.isFinite(x)) continue;
		if (lines.length === 0 || x - lines[lines.length - 1] > 1e-12) {
			lines.push(x);
		}
	}
	if (lines.length < 2) return lines;

	const r = ratio > 1 ? ratio : 1.4;
	const count = lines.length - 1;
	const lens = new Float64Array(count);
	const maxes = new Float64Array(count);
	for (let i = 0; i < count; i++) {
		lens[i] = lines[i + 1] - lines[i];
		maxes[i] = maxCell((lines[i] + lines[i + 1]) / 2);
	}

	const rightBounds = new Float64Array(count + 1);
	rightBounds[count] = Infinity;
	for (let i = count - 1; i >= 0; i--) {
		const len = lens[i];
		const max = maxes[i];
		const nextRight = rightBounds[i + 1];
		if (len <= max * 1.02 && len <= nextRight * r) {
			rightBounds[i] = len;
		} else {
			const preview = fillGap({
				len,
				leftCell: Infinity,
				rightCell: nextRight,
				max,
				ratio: r,
			});
			rightBounds[i] = preview.length > 0 ? preview[0] : Math.min(len, max);
		}
	}

	const out: number[] = [lines[0]];
	let prevCell = Infinity;
	for (let i = 0; i < count; i++) {
		const a = lines[i];
		const b = lines[i + 1];
		const len = lens[i];
		const max = maxes[i];
		const rightCell = rightBounds[i + 1];
		if (len <= max * 1.02 && len <= prevCell * r && len <= rightCell * r) {
			out.push(b);
			prevCell = len;
			continue;
		}
		const sizes = fillGap({
			len,
			leftCell: prevCell,
			rightCell,
			max,
			ratio: r,
		});
		let x = a;
		for (let k = 0; k < sizes.length - 1; k++) {
			x += sizes[k];
			out.push(x);
		}
		out.push(b);
		prevCell = sizes[sizes.length - 1];
	}
	return out;
};
