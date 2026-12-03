# 🎬 Movie Night

A spin-the-wheel movie picker for watching movies with friends.

**Live site:** https://alexgodly.github.io/movienight/

- **Spin the wheel**, then watch the pick or skip it and reroll
- Each movie shows **who recommended it**, whether they've **already seen it**, and whether they want to be **told about the watch party**
- **Paste a list** (one per line, `Friday the 13th - Alex` to set who recommended it) or load a `.txt` file
- **Series mode**: after watching *Friday the 13th*, the next part goes on the wheel for you
- **Rate** every movie (0–10) per friend
- **Live entries list** next to the wheel: type, edit or delete lines and the wheel updates instantly (plus Shuffle and A–Z)
- **Leaderboard** for this week, month, year or all time, by average rating, total points or movies watched, with charts
- **Best Taste Awards**: automatic weekly 🏅, monthly 🏆 and yearly 👑 trophies for the best recommender, with a trophy cabinet and hall of fame
- **Crew** with profile pictures and drag-to-reorder
- **Copy invite** button to paste the pick into your group chat
- **Accounts**: members log in with a username given by an admin; admins log in with username + password. Logins are remembered until you sign out
- **Profiles** for everyone with picture, picks, trophies and charts
- **Posters**, notes and years on movies (paste an image link)
- **Collections**: an ordered set of movies that lands on the wheel as one slice and always plays the next one
- **Activity log** with undo / redo for any change
- **Cloud sync**: everything is stored in Neon (Postgres) and updates live for everyone

The backend (in `backend/`) runs as a Neon Function next to the database.
