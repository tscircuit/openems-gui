export interface LineSpec {
	pos: number;
	priority: number;
}

export const mergeLines = (specs: LineSpec[], minSpacing: number): number[] => {
	const sorted = [...specs].sort((a, b) => a.pos - b.pos);
	const out: LineSpec[] = [];
	for (const s of sorted) {
		const last = out[out.length - 1];
		if (last && s.pos - last.pos < minSpacing) {
			if (s.priority >= 3 && last.priority >= 3) {
				if (s.pos - last.pos > 1e-6) out.push(s);
				else if (s.priority > last.priority) out[out.length - 1] = s;
			} else if (s.priority > last.priority) out[out.length - 1] = s;
			continue;
		}
		out.push(s);
	}
	return out.map((s) => s.pos);
};
