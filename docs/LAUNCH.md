# Launch checklist — going public

Blunder Atlas is built to be shared: the demo at
<https://msreekumar.github.io/blunder-atlas/> is the link for LinkedIn,
and this repo is the code behind it. Nothing here publishes anything by
itself — each step is a deliberate click by Manu.

## Before flipping anything

- [ ] **Check the employer outside-work policy.** This is a personal
      project on a personal theme (chess), built outside work with no
      employer code, data, or metrics — but confirm the policy on
      outside projects/open source before making it public under your
      real name, the same check planned for any work-adjacent project.
- [ ] Skim the repo as a stranger would: README, commit history, file
      list. Raw games, API caches, and personal reports are gitignored
      and were never pushed; the only personal numbers in the repo are
      the aggregate findings in the README previews and this file.
- [ ] Decide on the name/photo consistency: GitHub profile name, bio,
      and avatar should match LinkedIn (same name, same photo) so the
      link lands on a recognizable person.

## Go public

- [ ] Repo → **Settings → General → Danger Zone → Change visibility →
      Public**. (GitHub Pages on a free account requires a public repo.)
- [ ] Repo → **Settings → Pages → Build and deployment**: Source =
      "Deploy from a branch", Branch = `main`, Folder = `/docs`. Save.
      First deploy usually takes a minute or two.
- [ ] Open <https://msreekumar.github.io/blunder-atlas/> in a private /
      incognito window (so you're seeing what a stranger sees). Enter
      your own username, 12 months, and confirm the dashboard matches
      the known numbers: 4,090 games, 51.6% score, daypart residuals
      +9.3 pp (15:00–19:00) and −1.3 pp (02:00–06:00).
- [ ] Check the repo's **Actions** tab: CI green on the latest commit.
- [ ] Note the privacy shape of Pages: a published Pages site is public
      to anyone with the URL. On paid plans a Pages site can stay
      public even if the repo is later made private again — treat the
      demo URL as permanently public once shared. The demo itself only
      fetches public Chess.com data, directly to each visitor's
      browser; it has no backend, no analytics, and stores nothing.

## Profile polish

- [ ] Pin `blunder-atlas` on the GitHub profile (Customize your pins).
- [ ] Add a profile README (a repo named exactly `msreekumar` with a
      `README.md`): one line on who you are (Staff Data Scientist,
      agentic AI / RAG / evaluation), the demo link, and this repo.
- [ ] Add the demo URL to the repo's **About** section (website field)
      and a one-line description + topics (`chess`, `data-analysis`,
      `python`, `fastapi`, `statistics`).
- [ ] Optional: screenshot the live demo and add the PNGs to the
      README (the current previews are labeled SVG renders from real
      aggregate data).

## LinkedIn

- [ ] Add the demo to the profile **Featured** section with a title like
      "Blunder Atlas — analyze your Chess.com games in your browser".
- [ ] Post the launch draft below (edit freely — it's a starting point,
      not a script). Attach a screenshot of your own dashboard if you
      have one; posts with an image travel further.

### Draft launch post

> I analyzed 4,090 of my own chess games from the last 12 months, and
> the most honest finding wasn't about openings.
>
> Between 3–7pm I score 9.3 percentage points *above* what my rating
> predicts. Between 2–6am — where 1,239 of those games happened — I
> score 1.3 points *below* it. Same player, same openings, same
> opponent strength (the analysis controls for Elo expectation and
> time-class mix). The variable is the clock on the wall.
>
> Two more findings I didn't expect:
> • Tilt is a myth in my data. After a loss I score 51.4%, after a win
>   51.0%. The cost isn't chasing losses — it's *when* the sessions
>   happen.
> • My Slav Defense (41.2%, n=57) and Caro-Kann Classical (43.8%, n=88)
>   are leaking, while the London System (55.3%, n=228) and Caro-Kann
>   Exchange (56.2%, n=224) carry me. And 63% of my losses end in
>   checkmate, because I almost never resign.
>
> So I built Blunder Atlas: enter a Chess.com username and it shows
> your score patterns by time of day, opening, color, session and tilt
> — every number with its sample size and a 95% confidence interval,
> small samples flagged instead of headlined, correlations labeled as
> correlations. It runs entirely in your browser; your games are
> fetched directly from Chess.com and nothing is stored.
>
> Try it with your own username: https://msreekumar.github.io/blunder-atlas/
> Code: https://github.com/msreekumar/blunder-atlas
>
> Next layer is engine analysis — blunders by phase and clock, then a
> classifier for the specific tactics I keep missing. Curious what
> patterns other people find in their own games.
>
> #chess #datascience #python #opensource

Honest caveats already baked into the draft: the time-of-day effect is
controlled for opponent strength and format mix, not proven causal;
opening samples are modest (n in the dozens-to-hundreds); tilt is
measured within sessions inferred from game end times. Keep those
qualifiers if you edit — they're the difference between a data post and
a vibes post.
