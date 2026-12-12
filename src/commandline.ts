// commandline.ts: turns a list of arguments into one Windows command line.
//
// Windows doesn't hand a program a list of arguments. It hands over one
// string, and the program splits it back into a list. This quotes every
// argument so that the split gives back exactly the original list, whatever
// it contains: spaces, quotes, backslashes, & | $ % or text that looks like a
// --flag. No shell ever reads this string; it goes straight to the program.
//
// (node-pty can do this itself, but it leaves an argument unquoted when it
// already starts and ends with a quote, so `"a" --flag "b"` would split into
// three arguments. That's why the app does its own quoting.)

export function toWindowsCommandLine(args: string[]): string {
  return args.map(quoteArgument).join(' ');
}

function quoteArgument(arg: string): string {
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') {
      backslashes++;
      continue;
    }
    if (ch === '"') {
      // Backslashes before a quote are doubled, and the quote itself is escaped.
      out += '\\'.repeat(backslashes * 2 + 1) + '"';
    } else {
      // Backslashes anywhere else are just backslashes.
      out += '\\'.repeat(backslashes) + ch;
    }
    backslashes = 0;
  }
  // Backslashes at the very end sit before the closing quote, so double them.
  return out + '\\'.repeat(backslashes * 2) + '"';
}
