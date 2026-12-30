One row of short facts at the foot of a terminal session, most important first.

```jsx
<StatusLine columns={100} segments={[
  { text: 'abw 1 needs you', tone: 'warn' },
  'Opus 5.6',
  ['5h ', { meter: { used: 19, elapsed: 60 } }, ' 19% ↻10:00'],
]} />
```

- Each segment is one fact. A list inside a segment draws several spans as one fact.
- Use a tone only when the reader may need to act, and say why in the text.
- Leave out a segment that has nothing to say, or that this machine can't know.
- If `columns` cuts the row, drop a segment. A cut row is a mistake, not a style.
