# See what the compiler makes

Everything opens in the editor and the sidebar, so the features you already know work on it: outline, folding, find, go to definition, references, hovers and themes.

- **Show Bytecode** and **Show SSA** open the instructions beside your code. The instructions of the selected source line are highlighted, and selecting an instruction highlights its source line.
- In the SSA, **Go to Definition** on a value, a block or a `tir#N` closure jumps to where it is made, and **Find All References** lists its uses.
- **Compiler IR** in the Varn sidebar lists every function with its blocks, instructions and successors. Selecting one opens the SSA at that point.
- **Diff Source vs Bytecode** compares both in the native diff editor.
- **Open Stdlib Module** reads any standard library module without leaving the editor.
