-- WHICH GITHUB ENVIRONMENT HOLDS WHOSE BUILD CREDENTIAL.
--
-- WHY A TABLE. The environment used to be named `user-<discord id>`. Anybody who can read the
-- repository can list its environments, and the name is printed in every build log, so on a public
-- repository it published the Discord account behind each build. The name is now random, and this
-- row is the only place that connects it to a person.
--
-- LOSING A ROW LOSES THE CONNECTION, not the credential: the environment is still on GitHub, but
-- the bot no longer knows whose it is, and that person has to run `/credentials set` again.
--
-- NEVER EDIT THIS FILE once it has shipped: its sha256 is in `core_migrations`.

CREATE TABLE IF NOT EXISTS core_user_environments (
  user_id       TEXT    NOT NULL PRIMARY KEY,
  name          TEXT    NOT NULL UNIQUE,
  created_at_ms INTEGER NOT NULL
);
