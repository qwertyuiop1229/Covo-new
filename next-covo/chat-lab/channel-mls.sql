CREATE TABLE channel_relay(room TEXT,epoch INTEGER,kind TEXT,device TEXT,payload TEXT,created INTEGER,PRIMARY KEY(room,epoch,kind,device)) WITHOUT ROWID;
CREATE TABLE channel_packages(room TEXT,device TEXT,id TEXT,payload TEXT,expires INTEGER,epoch INTEGER,PRIMARY KEY(room,device,id),UNIQUE(room,device,epoch)) WITHOUT ROWID;
CREATE TABLE channel_leaders(room TEXT,epoch INTEGER,device TEXT,started INTEGER,PRIMARY KEY(room,epoch)) WITHOUT ROWID;
