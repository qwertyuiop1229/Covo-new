CREATE TABLE IF NOT EXISTS next_cases(id TEXT PRIMARY KEY,reporter TEXT NOT NULL,room TEXT NOT NULL,post TEXT NOT NULL,kind TEXT NOT NULL,reason TEXT NOT NULL,created INTEGER NOT NULL,status TEXT DEFAULT 'open',revision INTEGER DEFAULT 0,evidence TEXT NOT NULL,history TEXT DEFAULT '[]',UNIQUE(reporter,room,post));
CREATE INDEX IF NOT EXISTS next_cases_status ON next_cases(status,id);
CREATE INDEX IF NOT EXISTS next_cases_day ON next_cases(created,reporter);
CREATE TABLE IF NOT EXISTS next_ops(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,config TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS next_actions(actor TEXT,request TEXT,subject TEXT,PRIMARY KEY(actor,request)) WITHOUT ROWID;
