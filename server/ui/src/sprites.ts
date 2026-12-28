// Written by server/ui/sync-animals.mjs from Herdr Link's assets/scene.json. Change the drawings there.
/** Ink -> its tone on a light and on a dark page. */
export const INKS: Record<string, string[]> = {
  "c": ["#ded2e2", "#f3ece2"],
  "d": ["#8a4022", "#8a4630"],
  "f": ["#594659", "#66536a"],
  "h": ["#fff6e0", "#fff6e0"],
  "k": ["#2b2130", "#241724"],
  "l": ["#f3f0ff", "#e6e2fa"],
  "n": ["#d98a22", "#f0b35a"],
  "o": ["#dc7436", "#ee9355"],
  "p": ["#7a72bf", "#8d86cf"],
  "q": ["#5a5299", "#655ea6"],
  "s": ["#b7a4be", "#c9b8c6"],
  "w": ["#fff0dc", "#ffe6cb"]
};
export const ANIMALS: Record<"claude" | "codex" | "agy", Record<"look" | "a" | "b" | "rest", string[]>> = {
  "claude": {
    "look": ["..o......o..", "..oo....oo..", "..oooooooo..", "..okooooko..", "..oowwwwoo..", "..owwkkwwo..", "...owwwwo...", "..ooowwooo.o", "..ooowwooooo", "..ddowwodd.."],
    "a": [".......o.o..", "o......oooo.", "oo.....okoow", ".o....ooowwk", ".oooooooowww", ".ooooooooow.", ".oooooooowo.", ".owwwwwooo..", ".oo.....oo..", "d.d....d..d."],
    "b": [".......o.o..", ".o.....oooo.", "oo.....okoow", "oo....ooowwk", ".oooooooowww", ".ooooooooow.", ".oooooooowo.", ".owwwwwooo..", "..oo...oo...", "..dd...dd..."],
    "rest": ["............", "............", "............", "............", "............", ".......o..o.", "..oooo.oooo.", ".ooooooodood", "ooooooooowwk", "ooowwwooowdd"]
  },
  "codex": {
    "look": ["...cccccc...", "..cccccccc..", "ffccccccccff", ".ffffffffff.", "..fhffffhf..", ".csffffffsc.", "ccscffffcscc", "ccccccccccss", ".cssssssssc.", "...ff..ff..."],
    "a": ["...cc.cc....", "..ccccccccc.", ".ccccccccff.", ".cccccccffff", "cccccccffhff", ".ccccccsffff", ".cccccccsff.", "..ssssssss..", "..f.f..f.f..", ".f..f..f..f."],
    "b": ["...cc.cc....", "..ccccccccc.", ".ccccccccff.", ".cccccccffff", "cccccccffhff", ".ccccccsffff", ".cccccccsff.", "..ssssssss..", "...ff..ff...", "...ff..ff..."],
    "rest": ["............", "............", "............", "............", "...cc.cc....", "..ccccccc...", ".ccccccccff.", "ccccccccffff", "cccccccsffff", ".sssssssssff"]
  },
  "agy": {
    "look": ["..p......p..", "..pppppppp..", ".plllppplllp", ".plkklplkklp", ".plkklplkklp", ".pplllnlllpp", ".qpllnnnllq.", ".qpllllllpq.", "..qpllllpq..", "...nn..nn..."],
    "a": ["qq........qq", "qqq......qqq", ".qqqppppqqq.", "..qpkllkpq..", "...plnnlp...", "...pllllp...", "....pllp....", ".....pp.....", "............", "............"],
    "b": ["............", "....pppp....", "...pkllkp...", ".qqplnnlpqq.", "qqqpllllpqqq", "qq..pllp..qq", "q....pp....q", "............", "............", "............"],
    "rest": ["............", "..p......p..", "..pppppppp..", ".pllllllllp.", ".plkkllkklp.", ".pllllnlllp.", ".qpllllllpq.", ".qpllllllpq.", "..qpllllpq..", "...nn..nn..."]
  }
};
