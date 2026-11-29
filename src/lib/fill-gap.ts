export interface FillGapOptions {
	len: number;
	leftCell: number;
	rightCell: number;
	max: number;
	ratio: number;
}

/**
 * Splits an interval of length `len` into `k >= 2` smoothly graded cells
 * respecting local `max` cell size and boundary neighbour bounds.
 */
export const fillGap = ({
	len,
	leftCell,
	rightCell,
	max,
	ratio,
}: FillGapOptions): number[] => {
	if (!(len > 0) || !Number.isFinite(len)) return [];
	const r = ratio > 1 ? ratio : 1.4;
	const cap = max > 0 && Number.isFinite(max) ? max : len;
	const hasLeft = leftCell > 0 && Number.isFinite(leftCell);
	const hasRight = rightCell > 0 && Number.isFinite(rightCell);
	const startK = Math.max(2, Math.ceil((len - 1e-12) / cap));
	const maxK = Math.min(100000, startK + 512);

	let fallbackU: Float64Array | null = null;
	let fallbackUSum = 0;

	for (let k = startK; k <= maxK; k++) {
		const u = new Float64Array(k);
		u.fill(cap);
		if (hasLeft) {
			u[0] = Math.min(u[0], leftCell * r);
			for (let j = 1; j < k; j++) u[j] = Math.min(u[j], u[j - 1] * r);
		}
		if (hasRight) {
			u[k - 1] = Math.min(u[k - 1], rightCell * r);
			for (let j = k - 2; j >= 0; j--) u[j] = Math.min(u[j], u[j + 1] * r);
		}

		let uSum = 0;
		for (let j = 0; j < k; j++) uSum += u[j];
		if (uSum < len - 1e-12) continue;

		fallbackU = u;
		fallbackUSum = uSum;

		const l = new Float64Array(k);
		if (hasLeft) {
			l[0] = Math.max(l[0], leftCell / r);
			for (let j = 1; j < k; j++) l[j] = Math.max(l[j], l[j - 1] / r);
		}
		if (hasRight) {
			l[k - 1] = Math.max(l[k - 1], rightCell / r);
			for (let j = k - 2; j >= 0; j--) l[j] = Math.max(l[j], l[j + 1] * r);
		}

		let lSum = 0;
		let inverted = false;
		for (let j = 0; j < k; j++) {
			lSum += l[j];
			if (l[j] > u[j] + 1e-12) inverted = true;
		}

		if (inverted && lSum < len - 1e-12 && k < maxK) continue;

		if (!inverted && lSum <= len + 1e-12) {
			const t =
				uSum > lSum + 1e-15
					? Math.min(1, Math.max(0, (len - lSum) / (uSum - lSum)))
					: 1;
			return Array.from({ length: k }, (_, j) => (1 - t) * l[j] + t * u[j]);
		}

		let clampedSum = 0;
		const clamped = new Float64Array(k);
		for (let j = 0; j < k; j++) {
			clamped[j] = Math.min(l[j], u[j]);
			clampedSum += clamped[j];
		}
		if (clampedSum <= len + 1e-12 && uSum > clampedSum + 1e-15) {
			const t = Math.min(
				1,
				Math.max(0, (len - clampedSum) / (uSum - clampedSum)),
			);
			return Array.from(
				{ length: k },
				(_, j) => (1 - t) * clamped[j] + t * u[j],
			);
		}
		return Array.from({ length: k }, (_, j) => u[j] * (len / uSum));
	}

	if (fallbackU && fallbackUSum > 0) {
		const scale = len / fallbackUSum;
		return Array.from(
			{ length: fallbackU.length },
			(_, j) => fallbackU[j] * scale,
		);
	}
	const n = Math.max(2, startK);
	return Array.from({ length: n }, () => len / n);
};
