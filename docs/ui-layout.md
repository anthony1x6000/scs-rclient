# UI layout contract

The main window is one vertical stack: action buttons, the transfer strip, the
console, then the directory and credential rows.

```
body p-2                        ← window gutter
└─ AppFrame px-2                ← the app's horizontal edge
   ├─ RcloneActions  (py-2)
   ├─ ProgressPanel  (border + px-2 box padding)
   ├─ RcloneConsole  (buttons, panels, log box)
   └─ footer rows    (directory, credentials)
```

Rules:

1. `AppFrame` owns the left/right edge. Everything stacked in the window lives
   inside it.
2. A row inside the frame must not add its own horizontal margin or outer
   padding. Box padding (`px-2` inside a bordered panel or a button) is fine —
   it pads content inside that box, it does not move the box.
3. Need more separation? Add it to `AppFrame` once, not per row.

The progress strip shipped flush to the window gutter while every neighbour
had one more step of inset, so its border and bar stuck out on both sides. If a
new row looks wider than its neighbours, rule 2 is almost always the cause.
