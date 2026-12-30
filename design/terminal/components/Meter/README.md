Ten cells that show how much is used against how much of the time has gone.

```jsx
<Meter used={19} elapsed={60} />
```

- `used` draws the heavy rule, `elapsed` the tick. Heavy rule past the tick means it is going faster than it lasts.
- Any use at all shows, as a cross where it meets the tick. Only 100% fills every cell.
- Always print the percentage beside it. The meter adds the pace, not the number.
- Leave out `elapsed` when there is no time limit. If that leaves the meter repeating the number, leave out the meter.
- It uses the same arithmetic as the status line script, so use it rather than typing the glyphs.
