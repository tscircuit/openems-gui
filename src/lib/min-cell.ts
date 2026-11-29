export const minCell = (lines: number[]): number => {
	let m = Infinity;
	for (let i = 0; i + 1 < lines.length; i++) {
		m = Math.min(m, lines[i + 1] - lines[i]);
	}
	return m;
};
