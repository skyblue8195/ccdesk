/**
 * Minimal VT screen buffer — enough to reconstruct what a terminal *displays*.
 *
 * Why this exists: Claude Code's TUI positions text with cursor-move (CUP) sequences
 * instead of writing literal spaces, so stripping ANSI off the raw byte stream
 * produces text with the spaces removed ("/loopRepeataprompt..."). The desktop app
 * reads the xterm *screen*, so the baseline must be rendered the same way to be a
 * fair comparison. This emulates just the subset a Claude Code screen uses.
 */
export class Screen {
  constructor(cols = 100, rows = 30) {
    this.cols = cols
    this.rows = rows
    this.grid = Array.from({ length: rows }, () => Array(cols).fill(' '))
    this.row = 0
    this.col = 0
    this.pending = ''
  }

  #ensure(r, c) {
    if (r >= this.rows) {
      // scroll up
      while (r >= this.rows) {
        this.grid.shift()
        this.grid.push(Array(this.cols).fill(' '))
        r--
      }
      this.row = r
    }
    if (r < 0) r = 0
    if (c < 0) c = 0
    return { r, c }
  }

  #put(ch) {
    const { r, c } = this.#ensure(this.row, this.col)
    if (c >= this.cols) {
      // wrap
      this.col = 0
      this.row = r + 1
      this.#put(ch)
      return
    }
    this.grid[r][c] = ch
    this.col = c + 1
  }

  write(data) {
    this.pending += data
    let s = this.pending
    let i = 0
    while (i < s.length) {
      const ch = s[i]
      if (ch === '\u001b') {
        // OSC: ESC ] ... BEL or ST
        if (s[i + 1] === ']') {
          const bel = s.indexOf('\u0007', i)
          const st = s.indexOf('\u001b\\', i)
          let end = -1
          if (bel >= 0 && (st < 0 || bel < st)) end = bel + 1
          else if (st >= 0) end = st + 2
          if (end < 0) {
            this.pending = s.slice(i)
            return // incomplete, wait for more
          }
          i = end
          continue
        }
        // CSI: ESC [ params final
        if (s[i + 1] === '[') {
          let j = i + 2
          while (j < s.length && /[0-9;?<>!]/.test(s[j])) j++
          if (j >= s.length) {
            this.pending = s.slice(i)
            return // incomplete
          }
          const final = s[j]
          const params = s.slice(i + 2, j)
          const nums = params
            .replace(/[?<>!]/g, '')
            .split(';')
            .map((x) => (x === '' ? 0 : parseInt(x, 10)))
          this.#csi(final, nums)
          i = j + 1
          continue
        }
        // other 2-char escapes
        if (i + 1 < s.length) {
          i += 2
          continue
        }
        this.pending = s.slice(i)
        return
      }
      if (ch === '\r') {
        this.col = 0
        i++
        continue
      }
      if (ch === '\n') {
        this.row += 1
        this.#ensure(this.row, this.col)
        i++
        continue
      }
      if (ch === '\b') {
        this.col = Math.max(0, this.col - 1)
        i++
        continue
      }
      if (ch === '\u0007' || ch === '\u0000') {
        i++
        continue
      }
      this.#put(ch)
      i++
    }
    this.pending = ''
  }

  #csi(final, n) {
    const a = n[0] || 1
    const b = n[1] || 1
    switch (final) {
      case 'H':
      case 'f':
        this.row = (n[0] || 1) - 1
        this.col = (n[1] || 1) - 1
        this.#ensure(this.row, this.col)
        break
      case 'A':
        this.row = Math.max(0, this.row - a)
        break
      case 'B':
        this.row = this.row + a
        this.#ensure(this.row, this.col)
        break
      case 'C':
        this.col = Math.min(this.cols - 1, this.col + a)
        break
      case 'D':
        this.col = Math.max(0, this.col - a)
        break
      case 'E':
        this.row = this.row + a
        this.col = 0
        this.#ensure(this.row, this.col)
        break
      case 'F':
        this.row = Math.max(0, this.row - a)
        this.col = 0
        break
      case 'G':
        this.col = (n[0] || 1) - 1
        break
      case 'd':
        this.row = (n[0] || 1) - 1
        this.#ensure(this.row, this.col)
        break
      case 'K': {
        const mode = n[0] || 0
        const { r } = this.#ensure(this.row, this.col)
        if (mode === 0) for (let c = this.col; c < this.cols; c++) this.grid[r][c] = ' '
        else if (mode === 1) for (let c = 0; c <= this.col; c++) this.grid[r][c] = ' '
        else this.grid[r] = Array(this.cols).fill(' ')
        break
      }
      case 'J': {
        const mode = n[0] || 0
        const { r } = this.#ensure(this.row, this.col)
        if (mode === 0) {
          for (let c = this.col; c < this.cols; c++) this.grid[r][c] = ' '
          for (let rr = r + 1; rr < this.rows; rr++) this.grid[rr] = Array(this.cols).fill(' ')
        } else if (mode === 1) {
          for (let c = 0; c <= this.col; c++) this.grid[r][c] = ' '
          for (let rr = 0; rr < r; rr++) this.grid[rr] = Array(this.cols).fill(' ')
        } else {
          this.grid = Array.from({ length: this.rows }, () => Array(this.cols).fill(' '))
        }
        break
      }
      case 'X': {
        const { r } = this.#ensure(this.row, this.col)
        for (let c = this.col; c < Math.min(this.cols, this.col + a); c++) this.grid[r][c] = ' '
        break
      }
      case 'P': {
        const { r } = this.#ensure(this.row, this.col)
        for (let c = this.col; c < this.cols; c++) this.grid[r][c] = c + a < this.cols ? this.grid[r][c + a] : ' '
        break
      }
      default:
        break
    }
    void b
  }

  /** Lines of the current screen, trailing blanks trimmed. */
  text() {
    return this.grid.map((r) => r.join('').replace(/\s+$/, '')).join('\n')
  }
}
