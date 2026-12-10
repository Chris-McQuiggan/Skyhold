// Stand-in for a plugin instance in the resource budget (S5): a utility process that holds a
// small working set and wakes every second, like a plugin polling or keeping a socket alive.
// It measures the per-process floor of a utility process, not any real plugin's cost.
const cache = Array.from({ length: 20000 }, (_, i) => ({
	id: i,
	title: `Item ${i}`,
	at: Date.now(),
}));
setInterval(() => {
	cache[Math.floor(Math.random() * cache.length)].at = Date.now();
	JSON.stringify(cache.slice(0, 200));
}, 1000);
process.parentPort?.on("message", () => {});
