// Reconnect interrupted order streams while allowing the caller to cancel a pending retry.
function pause(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

// Each connection starts with the current snapshot. Discard incomplete frames
// from the previous connection and retry only transient failures.
export async function trackOrder(
  url,
  token,
  signal,
  update,
  notice,
  { connect = fetch, wait = pause } = {},
) {
  let delay = 1000;
  while (!signal.aborted) {
    try {
      const response = await connect(url, {
        headers: { Authorization: "Bearer " + token },
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status < 500 && ![408, 429].includes(response.status)) {
          notice("Tracking unavailable. Reset the demo to reconnect.");
          return;
        }
      } else {
        let buffer = "";
        for await (const chunk of response.body.pipeThrough(
          new TextDecoderStream(),
        )) {
          const frames = (buffer + chunk).split(/\r?\n\r?\n/);
          buffer = frames.pop();
          for (const frame of frames) {
            if (signal.aborted) return;
            if (!frame.startsWith("data: ")) continue;
            const snapshot = JSON.parse(frame.slice(6));
            delay = 1000;
            notice("");
            update(snapshot);
          }
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof TypeError || error instanceof DOMException))
        throw error;
    }
    if (signal.aborted) return;
    notice("Reconnecting to live tracking…");
    await wait(delay, signal);
    delay = Math.min(delay * 2, 15000);
  }
}
