# Launch checklist — v0.10, LinkedIn traffic

Blunder Atlas is public and the demo is live:
<https://msreekumar.github.io/blunder-atlas/> is the link for
LinkedIn, and this repo is the code behind it. v0.8 was the MVP
launch point, v0.9 added the shareable warrior-personality card,
and v0.10 adds Lichess usernames on the demo (with an engine
snapshot from Lichess-analyzed games) plus specific, from-your-own-
games opening repairs: coach-first page, thinking principles,
piece-personality fun stats, archetype share card with compare
link, opening repairs, starter drills, returning-visitor storage.
Fine-tuning continues after launch; browser Stockfish and
accounts/sync are explicitly *not* launch blockers — they are the
follow-up posts.

Nothing here publishes anything by itself — each step is a
deliberate click by Manu.

## Already done

- [x] Repo public, GitHub Pages live from `main` / `/docs`
- [x] Demo verified with the known numbers: 4,090 games, 51.6
      points per 100 games, 15:00–19:00 about +9.3 vs expectation,
      02:00–06:00 about −1.3
- [x] CI green on push (pytest; Node suite run locally)
- [x] Raw games, caches, and personal reports gitignored and never
      pushed; only aggregate findings appear in docs
- [x] Privacy shape: demo fetches public Chess.com data directly
      to the visitor's browser, no server/account/analytics;
      returning-visitor summary/checklist/drill progress stay in
      that browser's local storage with export/import/forget

## Before posting (the five-minute profile step)

- [ ] **Employer outside-work policy** confirmed for a personal,
      real-name open-source project (no employer code/data/metrics).
- [ ] GitHub profile fields: name, bio, demo URL, location
      (ready-to-paste text in the profile polish pack).
- [ ] Repo About: one-line description, demo website, topics
      (`chess`, `data-analysis`, `python`, `fastapi`, `statistics`,
      `stockfish`, `lichess`, `spaced-repetition`).
- [ ] Pin `blunder-atlas` only (Customize your pins); leave the
      old fork unpinned.
- [ ] Create the empty public repo named exactly `msreekumar`,
      then push the profile README from the polish pack in one
      approval.
- [ ] Name/photo consistency between GitHub and LinkedIn.

## Phone test (real device, start to finish)

- [ ] Open the demo on your phone in a private/incognito tab.
- [ ] Run your username, 12 months: coach card, principles, your
      week, piece personality, opening repairs, drills, our deal —
      in that order, no horizontal scroll, tap targets comfortable.
- [ ] Tick a week item, answer a drill, close the tab, reopen:
      welcome-back restore, checklist and drill progress intact.
- [ ] Copy the piece-personality share text and paste it somewhere
      to confirm it reads well.
- [ ] Share the warrior card (PNG + text) to a friend; open the
      `?vs=` compare link in a private tab and confirm the compare
      prompt shows.
- [ ] Screenshot the coach card + piece personality on the phone;
      replace/extend the README SVG previews with real PNGs
      (manual upload — the connector cannot push binaries).

## LinkedIn

- [ ] Add the demo to **Featured**: title "Blunder Atlas — your
      personal chess coach, trained on your own games", link the
      demo, description from the polish pack.
- [ ] Post the draft below (edit freely), attach the phone
      screenshot, pin the post.
- [ ] First comment: link the repo and invite people to share
      their warrior personality card / piece personality /
      allow-vs-miss leak.

### Draft launch post (v0.9, verified numbers only)

> I built a personal chess coach trained on my own games — because
> generic puzzles weren't fixing the mistakes I actually make.
>
> It started with 4,090 of my games from the last 12 months.
> Between 3–7pm I score 9.3 points per 100 games *above* what my
> rating predicts. Between 2–6am — where 1,239 of those games
> happened — 1.3 points *below* it. Opponent strength and format
> mix controlled for. The variable is the clock on the wall.
>
> Then Stockfish over my 300 most recent rapid games: the
> middlegame is where I bleed (6.8 blunders per 100 moves vs 1.2
> in the opening), and I fight back better than I close out —
> about 65 points per 100 clearly-winning games, 35 rescued from
> clearly-losing ones.
>
> The motif classifier named it precisely: I *allow* tactics far
> more than I miss them — hanging pieces 131 times, forks 101, in
> 12,576 moves. So my training target isn't calculation. It's one
> thinking habit, in the spirit of GM Smirnov's system: *what
> does my opponent want to do next — and what is en prise after
> my move?*
>
> And because a coach should also make you smile, it knows my
> piece personality: my rook is my favorite piece (26,988 moves),
> my knight is the one I give away most (6,734 captures), my
> queen delivers checkmate most (417 times) and joins the party
> around move 13, and 294 of my pawns made it all the way.
>
> Blunder Atlas is now a gym: enter a Chess.com username and meet
> your coach — strengths first, one focus, thinking principles
> chosen from your numbers, a week of concrete actions, opening
> repairs from your own losses, drills, and a re-test date.
> Locally it goes further: Lichess import, Stockfish diagnosis,
> drills from your own positions with spaced repetition, dated
> snapshots, a coaching plan citing its numbers, friend
> comparison, and full export of your own database. My first
> plan: stop allowing hanging pieces (1.04 per 100 moves → target
> 0.78), 40 drills a week, re-test January 11.
>
> Try it with your username — it runs in your browser, no account:
> https://msreekumar.github.io/blunder-atlas/
> Code: https://github.com/msreekumar/blunder-atlas
>
> It even names how I fight: I'm The Night-Owl Warrior with a
> streak of The Comeback Artist (79% of my games end between 11pm
> and 6am; only 18% of my losses end in resignation). Share yours
> back — the card has a compare link.
>
> Curious what other people find — especially your warrior
> personality, and whether your leak is allowing tactics or
> missing them. Mine was not the one I expected.
>
> #chess #datascience #python #opensource

Keep the qualifiers if editing: time-of-day is controlled for
opponent strength/format, not proven causal; engine/motif numbers
are a 300-game rapid subset and motif labels are heuristics
(43.2% of 1,015 mistake+ candidates classified); the 2–6am score
drop is *not* explained by blunder rate in that subset. Hosted
demo is Layer-0 + principles + fun stats + archetype card +
starter drills;
engine/personalized drills/personal space run locally — don't
imply the live page does engine analysis. Thinking principles are
paraphrased, inspired by GM Igor Smirnov's approach — not course
material.

## After launch (fine-tune in public)

- Browser Stockfish WASM: engine + personalized drills in the page
- Lichess + comparison on the demo
- Board viewer, opening-repair packs, session streaks
- January 11 re-test post: same measures, fresh games
