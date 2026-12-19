# Privacy

**Nothing leaves the machine.** The page opens a file the reader chooses, in the tab, and has no
network code: no fetch, no XHR, no analytics, no font or image request. There is no account, no
server, and no telemetry.

Closing the tab discards the data. The app writes nothing to disk except the export the reader asks
for.

If a future version adds an engine that downloads WebAssembly, that download is the only network
request it will make, and it will be documented here with its size before it ships.
