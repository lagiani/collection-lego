// Requête avec nouvelles tentatives : les API publiques (TCGdex, Cardmarket, BCE)
// ont parfois des pannes de quelques secondes ou minutes.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchRetry(url, opts = {}, delays = [5000, 20000, 60000]) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, opts);
      if (res.status < 500 && res.status !== 429) return res;
      if (attempt >= delays.length) return res;
      console.log(`${new URL(url).host} : ${res.status}, nouvel essai dans ${delays[attempt] / 1000} s`);
    } catch (e) {
      if (attempt >= delays.length) throw e;
      console.log(`${new URL(url).host} : ${e.message}, nouvel essai dans ${delays[attempt] / 1000} s`);
    }
    await sleep(delays[attempt]);
  }
}

export async function fetchJson(url, opts) {
  const res = await fetchRetry(url, opts);
  if (!res.ok) throw new Error(`${new URL(url).host} : ${res.status}`);
  return res.json();
}
