const where = { device: 'auto', build: 'CPU', error: null, auto: 'CPU', card: null };

/** What `GET /v1/tools/devices` answers: every tool names where it computes. */
export const toolDevicesFixture = {
  tools: Object.fromEntries(['stems', 'midi', 'restore', 'recognise', 'effects', 'foley', 'voice'].map(tool => [tool, where])),
};
