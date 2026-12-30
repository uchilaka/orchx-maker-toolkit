A terminal excerpt: what was typed, what came back, and an optional status line.

```jsx
<CommandSample title="Install" columns={72}
  lines={[{ prompt: true, text: 'mise run install:claude-global browse' }, { text: 'browse installed', tone: 'good' }]} />
```

- Show real commands and real output, at the width people have. Label anything proposed as proposed in the title.
- The prompt can't be selected, so copying a line copies the command alone.
- `spans` replaces `text` when a line needs two tones or a meter.
- It follows the page theme. Pass `theme="dark"` only when the terminal should stay dark on a light page.
