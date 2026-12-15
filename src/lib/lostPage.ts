// The lost page: the hero of the secret game (src/components/SecretRunner.tsx), also peeking out
// of an empty search (src/components/LostPeek.tsx). Pixel art as rows of letters:
// # the outline, . paper, k ink (eyes and mouth), space: nothing.
export const PAGE_BODY = [
  "#########   ",
  "#.......##  ",
  "#.......#.# ",
  "#.......#..#",
  "#.......####",
  "#..........#",
  "#..k....k..#",
  "#..k....k..#",
  "#..........#",
  "#....kk....#",
  "#..........#",
  "############",
];
/** Crosses for eyes, after a crash (rows 5 to 7). */
export const PAGE_DEAD_EYES = ["#.k.k..k.k.#", "#..k....k..#", "#.k.k..k.k.#"];
export const LEGS = {
  a: ["   #    #   ", "   ##   ##  "],
  b: ["    #  #    ", "    ## ##   "],
  air: ["  #      #  ", "            "],
};
