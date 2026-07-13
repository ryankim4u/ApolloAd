require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const MySQLStoreFactory = require('express-mysql-session');

const authRoutes = require('./routes/auth');
const contactRoutes = require('./routes/contact');
const campaignsRoutes = require('./routes/campaigns');
const cardsRoutes = require('./routes/cards');
const analyticsRoutes = require('./routes/analytics');
const segmentsRoutes = require('./routes/segments');
const adAccountsRoutes = require('./routes/ad-accounts');
const contentRoutes = require('./routes/content');
const { startScheduler } = require('./lib/scheduler');

const app = express();
const PORT = process.env.PORT || 3000;

const MySQLStore = MySQLStoreFactory(session);
const sessionStore = new MySQLStore({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'apollo_ad',
  createDatabaseTable: true,
});

app.use(express.json());
app.use(session({
  key: 'apollo_ad_sid',
  secret: process.env.SESSION_SECRET || 'change_this_to_a_long_random_string',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    maxAge: 1000 * 60 * 60 * 24 * 7, // 7일
  },
}));

app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', authRoutes);
app.use('/api', contactRoutes);
app.use('/api/campaigns', campaignsRoutes);
app.use('/api/cards', cardsRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/segments', segmentsRoutes);
app.use('/api/ad-accounts', adAccountsRoutes);
app.use('/api/content', contentRoutes);

app.listen(PORT, () => {
  console.log(`Apollo Ad server running at http://localhost:${PORT}`);
  startScheduler();
});
