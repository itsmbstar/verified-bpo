const express = require('express');
const path = require('path');
const dotenv = require('dotenv');
const session = require('express-session');
const crypto = require('crypto');
const compression = require('compression');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const NodeCache = require('node-cache');
const Fuse = require('fuse.js');
const slugify = require('slugify');
const connectFlash = require('connect-flash');

dotenv.config();

// ===== FIREBASE =====
const { initializeApp } = require('firebase/app');
const { 
  getFirestore, 
  collection, 
  getDocs, 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc,
  deleteDoc,
  query, 
  where, 
  addDoc,
  orderBy,
  limit,
  increment
} = require('firebase/firestore');

const app = express();

// ===== CACHE SETUP =====
const cache = new NodeCache({
  stdTTL: 300,
  checkperiod: 60,
  useClones: false
});

// ===== MIDDLEWARE =====
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",   // ← allows inline <script> and event handlers
        "https://cdnjs.cloudflare.com",
        "https://www.google.com"
      ],
      scriptSrcAttr: ["'unsafe-inline'"],   // ← explicitly allows inline event handlers like onclick
      styleSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://cdnjs.cloudflare.com",
        "https://fonts.googleapis.com"
      ],
      imgSrc: ["'self'", "data:", "https:"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
      connectSrc: ["'self'", "https://firestore.googleapis.com"]
    }
  }
}));

app.use(compression());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: 'Too many requests, please try again later.'
});
app.use('/api/', limiter);

// Static files
app.use(express.static(path.join(__dirname, 'public')));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Session
app.use(session({
  secret: process.env.SESSION_SECRET || 'verifiedbpo-production-key',
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000, httpOnly: true }
}));

app.use(connectFlash());

// Global variables
app.use((req, res, next) => {
  res.locals.flash = {
    success: req.flash('success'),
    error: req.flash('error'),
  };
  res.locals.admin = req.session.admin || null;
  res.locals.currentPath = req.path;
  res.locals.siteUrl = process.env.SITE_URL || 'https://verifiedbpo.com';
  res.locals.year = new Date().getFullYear();
  next();
});

// ===== FIREBASE CONFIG =====
const firebaseConfig = {
  apiKey: process.env.FIREBASE_API_KEY,
  authDomain: process.env.FIREBASE_AUTH_DOMAIN,
  projectId: process.env.FIREBASE_PROJECT_ID,
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.FIREBASE_APP_ID
};

let db;
try {
  const firebaseApp = initializeApp(firebaseConfig);
  db = getFirestore(firebaseApp);
  console.log('✅ Firebase initialized');
} catch (error) {
  console.error('❌ Firebase error:', error);
  process.exit(1);
}

// ===== ENCRYPTION (from live) =====
function encryptData(text) {
  if (!text) return '';
  try {
    const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'default-encryption-key-change-this';
    const key = crypto.scryptSync(ENCRYPTION_KEY, 'salt', 32);
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    return iv.toString('hex') + ':' + encrypted;
  } catch (error) {
    console.error('Encryption error:', error);
    return text;
  }
}

function decryptData(encryptedText) {
  if (!encryptedText) return '';
  try {
    const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'default-encryption-key-change-this';
    const key = crypto.scryptSync(ENCRYPTION_KEY, 'salt', 32);
    const parts = encryptedText.split(':');
    if (parts.length !== 2) return '';
    const iv = Buffer.from(parts[0], 'hex');
    const encrypted = Buffer.from(parts[1], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (error) {
    console.error('Decryption error:', error);
    return '';
  }
}

// ===== HELPERS =====
function formatDate(dateString) {
  if (!dateString) return '';
  const date = new Date(dateString);
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function getWalkinStatus(dateTimestamp) {
  if (!dateTimestamp) return 'expired';
  const now = new Date();
  const walkInDate = new Date(dateTimestamp);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const walkInDateOnly = new Date(walkInDate.getFullYear(), walkInDate.getMonth(), walkInDate.getDate());
  if (walkInDateOnly.getTime() === today.getTime()) return 'today';
  if (walkInDateOnly.getTime() > today.getTime()) return 'upcoming';
  return 'expired';
}

function getDaysUntil(dateTimestamp) {
  if (!dateTimestamp) return 'N/A';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const walkInDate = new Date(dateTimestamp);
  const walkInDateOnly = new Date(walkInDate.getFullYear(), walkInDate.getMonth(), walkInDate.getDate());
  const diffTime = walkInDateOnly.getTime() - today.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return 'Expired';
  if (diffDays === 0) return 'TODAY';
  if (diffDays === 1) return 'Tomorrow';
  return `${diffDays} days`;
}

function generateMeta(title, description, keywords = '') {
  return {
    title: title ? `${title} | VerifiedBPO` : 'VerifiedBPO - Find BPO Jobs in India',
    description: description || 'Find latest BPO jobs, call center jobs, and walk-in interviews in India. Verified by professionals.',
    keywords: keywords || 'BPO jobs, call center jobs, voice process, non-voice jobs, work from home'
  };
}

function generateJobSchema(job) {
  // Safely convert timestamp to ISO string
  let datePosted = new Date().toISOString();
  if (job.timestamp) {
    try {
      const d = new Date(job.timestamp);
      if (!isNaN(d.getTime())) datePosted = d.toISOString();
    } catch (e) {}
  }

  const schema = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    "title": job.jobRole || job.role,
    "description": job.description || `${job.jobRole || job.role} position at ${job.companyName}`,
    "hiringOrganization": {
      "@type": "Organization",
      "name": job.companyName
    },
    "jobLocation": {
      "@type": "Place",
      "address": {
        "@type": "PostalAddress",
        "addressLocality": job.workLocation || job.city,
        "addressCountry": "IN"
      }
    },
    "employmentType": job.jobType || "FULL_TIME",
    "datePosted": datePosted
  };
  if (job.package) {
    schema.baseSalary = {
      "@type": "MonetaryAmount",
      "currency": "INR",
      "value": {
        "@type": "QuantitativeValue",
        "value": parseInt(job.package) || 0,
        "unitText": "MONTH"
      }
    };
  }
  return schema;
}

function requireAdmin(req, res, next) {
  if (!req.session.admin) {
    // If it's an API request, return JSON error (no redirect)
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({ success: false, message: 'Unauthorized. Please login.' });
    }
    req.flash('error', 'Please login first');
    return res.redirect('/admin-login');
  }
  next();
}

// ===== DATABASE HELPERS =====
const CITIES = [
  { name: 'Mumbai', slug: 'mumbai' },
  { name: 'Bangalore', slug: 'bangalore' },
  { name: 'Pune', slug: 'pune' },
  { name: 'Hyderabad', slug: 'hyderabad' },
  { name: 'Chennai', slug: 'chennai' },
  { name: 'Delhi', slug: 'delhi' },
  { name: 'Kolkata', slug: 'kolkata' },
  { name: 'Ahmedabad', slug: 'ahmedabad' },
  { name: 'Noida', slug: 'noida' },
  { name: 'Gurgaon', slug: 'gurgaon' }
];

async function getJobs(filters = {}, page = 1, perPage = 20) {
  const cacheKey = `jobs_${JSON.stringify(filters)}_${page}_${perPage}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  try {
    let constraints = [];

    // Apply filters (where clauses)
    if (filters.city) {
      const cityObj = CITIES.find(c => c.slug === filters.city || c.name === filters.city);
      if (cityObj) constraints.push(where('workLocation', '==', cityObj.name));
    }
    if (filters.jobType) constraints.push(where('voiceType', '==', filters.jobType));
    if (filters.workMode) constraints.push(where('workMode', '==', filters.workMode));
    if (filters.shiftType) constraints.push(where('shiftType', '==', filters.shiftType));
    if (filters.company) constraints.push(where('companyName', '==', filters.company));

    // ⚠️ Only add orderBy if NO filters are applied
    // This avoids composite index requirements
    if (Object.keys(filters).length === 0) {
      constraints.push(orderBy('timestamp', 'desc'));
    }

    constraints.push(limit(perPage));

    const q = query(collection(db, 'jobs'), ...constraints);
    const snapshot = await getDocs(q);
    const jobs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const result = { jobs, total: jobs.length };
    cache.set(cacheKey, result);
    return result;
  } catch (error) {
    console.error('Error fetching jobs:', error);
    return { jobs: [], total: 0 };
  }
}

async function getAllJobs() {
  const cacheKey = 'all_jobs';
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    const snapshot = await getDocs(collection(db, 'jobs'));
    const jobs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    cache.set(cacheKey, jobs, 3600);
    return jobs;
  } catch (error) {
    console.error('Error fetching all jobs:', error);
    return [];
  }
}

async function getBlogPosts() {
  const cacheKey = 'blog_posts';
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    const q = query(collection(db, 'blogPosts'), orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const posts = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    cache.set(cacheKey, posts);
    return posts;
  } catch (error) {
    console.error('Error fetching blog posts:', error);
    return [];
  }
}

async function getWalkins() {
  const cacheKey = 'walkins_all';
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    const snapshot = await getDocs(
      query(collection(db, 'walkins'), orderBy('dateTimestamp', 'asc'))
    );
    const walkins = snapshot.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        ...data,
        status: getWalkinStatus(data.dateTimestamp),
        formattedDate: formatDate(data.date)
      };
    }).filter(w => w.status === 'upcoming' || w.status === 'today');
    cache.set(cacheKey, walkins);
    return walkins;
  } catch (error) {
    console.error('Error fetching walkins:', error);
    return [];
  }
}

async function getCompanies() {
  const cacheKey = 'companies_list';
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    const jobs = await getAllJobs();
    const companies = [...new Set(jobs.map(job => job.companyName).filter(Boolean))];
    cache.set(cacheKey, companies, 3600);
    return companies;
  } catch (error) {
    console.error('Error fetching companies:', error);
    return [];
  }
}

// ===== SMART SEARCH =====
async function smartSearch(queryText) {
  const cacheKey = `search_${queryText.toLowerCase().trim()}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    const allJobs = await getAllJobs();
    if (!allJobs.length) return [];
    const options = {
      keys: [
        { name: 'jobRole', weight: 0.4 },
        { name: 'companyName', weight: 0.3 },
        { name: 'workLocation', weight: 0.2 },
        { name: 'description', weight: 0.1 }
      ],
      threshold: 0.4,
      includeScore: true,
      minMatchCharLength: 2,
      ignoreLocation: true,
      shouldSort: true,
      useExtendedSearch: true,
      distance: 100
    };
    const fuse = new Fuse(allJobs, options);
    const results = fuse.search(queryText, { limit: 30 });
    const searchResults = results.map(result => ({ ...result.item, _score: result.score }));
    cache.set(cacheKey, searchResults, 300);
    return searchResults;
  } catch (error) {
    console.error('Search error:', error);
    return [];
  }
}

// ==================== PUBLIC ROUTES ====================

// Homepage
app.get('/', async (req, res) => {
  try {
    // Get total job count
    const allJobsSnapshot = await getDocs(collection(db, 'jobs'));
    const totalJobs = allJobsSnapshot.size;

    // Get latest 6 jobs (order by timestamp, not createdAt)
    const jobsSnapshot = await getDocs(
      query(collection(db, 'jobs'), orderBy('timestamp', 'desc'), limit(6))
    );
    const jobs = jobsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    const walkins = await getWalkins();
    const posts = await getBlogPosts();
    const companies = await getCompanies();

    const meta = generateMeta(
      'BPO Jobs in India',
      'Find latest BPO jobs, call center jobs, and walk-in interviews in India. Verified by professionals.'
    );

    res.render('index', {
      jobs: jobs,
      totalJobs: totalJobs,        // ✅ real total
      walkins,
      blogs: posts,
      hasWalkins: walkins.length > 0,
      companies,
      cities: CITIES,
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational'],
      meta,
      currentPath: '/',
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Homepage error:', error);
    res.render('index', {
      jobs: [],
      totalJobs: 0,
      walkins: [],
      blogs: [],
      hasWalkins: false,
      meta: generateMeta(),
      admin: req.session.admin || null
    });
  }
});
// Jobs page
app.get('/jobs', async (req, res) => {
  try {
    const { city, type, mode, shift, company, search, page = 1 } = req.query;
    let filters = {};
    if (city) filters.city = city;
    if (type) filters.jobType = type;
    if (mode) filters.workMode = mode;
    if (shift) filters.shiftType = shift;
    if (company) filters.company = company;

    let jobs = [], total = 0;
    if (search) {
      const results = await smartSearch(search);
      jobs = results;
      total = results.length;
    } else {
      const result = await getJobs(filters, parseInt(page), 20);
      jobs = result.jobs;
      total = result.total;
    }

    const cityObj = CITIES.find(c => c.slug === city);
    const meta = generateMeta(
      cityObj ? `BPO Jobs in ${cityObj.name}` : 'BPO Jobs',
      cityObj ? `Find latest BPO jobs in ${cityObj.name}.` : 'Find latest BPO jobs across India.'
    );
    const companies = await getCompanies();

res.render('jobs', {
  jobs,
  total,
  cities: CITIES,
  companies,
  jobTypes: ['voice', 'non-voice', 'semi-voice'],
  workModes: ['wfh', 'onsite', 'hybrid'],
  shiftTypes: ['day', 'night', 'rotational'],
  currentFilters: req.query,
  meta,
  currentPath: '/jobs',
  admin: req.session.admin || null,
  page: 1,
  pages: 1,
  buildQueryString: (filters) => {
    const params = new URLSearchParams();
    Object.keys(filters).forEach(key => {
      if (filters[key] && filters[key] !== '') params.append(key, filters[key]);
    });
    return params.toString() ? '&' + params.toString() : '';
  }
});
  } 
  catch (error) {
    console.error('Jobs error:', error);
    res.render('jobs', {
      jobs: [],
      total: 0,
      meta: generateMeta(),
      admin: req.session.admin || null
    });
    
  }
});

// Job detail
app.get('/job/:id', async (req, res) => {
  try {
    const jobDoc = await getDoc(doc(db, 'jobs', req.params.id));
    if (!jobDoc.exists()) {
      return res.status(404).render('404', {
        meta: generateMeta('Job Not Found'),
        currentPath: req.path,
        admin: req.session.admin || null
      });
    }

    const job = { id: jobDoc.id, ...jobDoc.data() };
    // Decrypt HR data
    job.hrNumber = job.hrNumberEncrypted ? decryptData(job.hrNumberEncrypted) : null;
    job.hrWhatsapp = job.hrWhatsappEncrypted ? decryptData(job.hrWhatsappEncrypted) : null;
    job.hrEmail = job.hrEmailEncrypted ? decryptData(job.hrEmailEncrypted) : null;

    const meta = generateMeta(
      `${job.jobRole} at ${job.companyName}`,
      `${job.jobRole} job at ${job.companyName} in ${job.workLocation}. ${(job.description || '').substring(0, 160)}`
    );
    const jobSchema = generateJobSchema(job);

    // Track view
    await updateDoc(doc(db, 'jobs', req.params.id), { views: increment(1) });

    res.render('job-detail', {
      job,
      similarJobs: [],
      meta,
      jobSchema: JSON.stringify(jobSchema),
      currentPath: `/job/${req.params.id}`,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Job detail error:', error);
    res.status(500).render('error', {
      message: 'Error loading job details',
      meta: generateMeta('Error'),
      admin: req.session.admin || null
    });
  }
});

// Blog listing
app.get('/blog', async (req, res) => {
  try {
    const posts = await getBlogPosts();
    const meta = generateMeta(
      'BPO Blog',
      'Latest insights, tips, and news about BPO jobs, career growth, and industry trends.'
    );
    res.render('blog', {
      posts,
      meta,
      currentPath: '/blog',
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Blog error:', error);
    res.render('blog', {
      posts: [],
      meta: generateMeta('Blog'),
      admin: req.session.admin || null
    });
  }
});

// Blog detail
app.get('/blog/:slug', async (req, res) => {
  try {
    const q = query(collection(db, 'blogPosts'), where('slug', '==', req.params.slug));
    const snapshot = await getDocs(q);
    if (snapshot.empty) {
      return res.status(404).render('404', {
        meta: generateMeta('Blog Not Found'),
        admin: req.session.admin || null
      });
    }
    const post = { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    const meta = generateMeta(post.title, post.excerpt || post.title.substring(0, 160));
    // Increment views
    await updateDoc(doc(db, 'blogPosts', post.id), { views: increment(1) });
    res.render('blog-post', {
      post: post,
      meta,
      currentPath: `/blog/${req.params.slug}`,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Blog detail error:', error);
    res.status(500).render('error', {
      message: 'Error loading blog post',
      meta: generateMeta('Error'),
      admin: req.session.admin || null
    });
  }
});
// Walk-in listing
app.get('/walk-in-jobs', async (req, res) => {
  try {
    const allWalkins = await getWalkins();
    const selectedCity = req.query.city || 'all';
    const selectedTimeframe = req.query.timeframe || 'all';
    const page = parseInt(req.query.page) || 1;
    const perPage = 10;

    let filtered = allWalkins;
    if (selectedCity !== 'all') {
      const cityObj = CITIES.find(c => c.slug === selectedCity);
      if (cityObj) filtered = filtered.filter(w => w.city === cityObj.name);
    }
    if (selectedTimeframe === 'week') {
      const now = new Date();
      const weekLater = new Date(now); weekLater.setDate(now.getDate() + 7);
      filtered = filtered.filter(w => {
        const wDate = new Date(w.dateTimestamp);
        return wDate >= now && wDate <= weekLater;
      });
    } else if (selectedTimeframe === 'month') {
      const now = new Date();
      const monthLater = new Date(now); monthLater.setMonth(now.getMonth() + 1);
      filtered = filtered.filter(w => {
        const wDate = new Date(w.dateTimestamp);
        return wDate >= now && wDate <= monthLater;
      });
    }

    const total = filtered.length;
    const pages = Math.ceil(total / perPage) || 1;
    const start = (page - 1) * perPage;
    const paginated = filtered.slice(start, start + perPage);

    const meta = generateMeta(
      'Walk-in Interviews',
      'Find upcoming walk-in interviews for BPO jobs. Direct walk-in opportunities in India.'
    );

    res.render('walkin/list', {
      walkins: paginated,
      cities: CITIES,
      meta,
      currentPath: '/walk-in-jobs',
      selectedCity,
      selectedTimeframe,
      page,
      pages,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Walk-in list error:', error);
    res.render('walkin/list', {
      walkins: [],
      cities: CITIES,
      meta: generateMeta('Walk-in Interviews'),
      admin: req.session.admin || null,
      selectedCity: 'all',
      selectedTimeframe: 'all',
      page: 1,
      pages: 1
    });
  }
});

// Walk-in detail
app.get('/walk-in/:slug', async (req, res) => {
  try {
    const q = query(collection(db, 'walkins'), where('slug', '==', req.params.slug));
    const snapshot = await getDocs(q);
    if (snapshot.empty) {
      return res.status(404).render('404', {
        meta: generateMeta('Walk-in Not Found'),
        admin: req.session.admin || null
      });
    }
    const walkIn = { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    walkIn.status = getWalkinStatus(walkIn.dateTimestamp);
    walkIn.daysUntil = getDaysUntil(walkIn.dateTimestamp);
    walkIn.formattedDate = formatDate(walkIn.date);

    const meta = generateMeta(
      `${walkIn.role} Walk-in at ${walkIn.companyName}`,
      `Walk-in interview for ${walkIn.role} at ${walkIn.companyName} on ${walkIn.formattedDate}`
    );

    const allWalkins = await getWalkins();
    const relatedWalkins = allWalkins
      .filter(w => w.city === walkIn.city && w.id !== walkIn.id)
      .slice(0, 3);

    res.render('walkin/detail', {
      walkIn,
      relatedWalkins,
      meta,
      currentPath: `/walk-in/${req.params.slug}`,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Walk-in detail error:', error);
    res.status(500).render('error', {
      message: 'Error loading walk-in details',
      meta: generateMeta('Error'),
      admin: req.session.admin || null
    });
  }
});

// ===== STATIC PAGES =====
app.get('/about', (req, res) => {
  const meta = generateMeta('About VerifiedBPO', 'Learn about VerifiedBPO.');
  res.render('about', { meta, currentPath: '/about', admin: req.session.admin || null });
});

app.get('/contact', (req, res) => {
  const meta = generateMeta('Contact VerifiedBPO', 'Get in touch with VerifiedBPO.');
  res.render('contact', { meta, currentPath: '/contact', admin: req.session.admin || null });
});

app.get('/terms', (req, res) => {
  res.render('terms', { admin: req.session.admin || null });
});

app.get('/privacy', (req, res) => {
  res.render('privacy', { admin: req.session.admin || null });
});

// ===== ADMIN ROUTES =====

// Admin login page
// Admin Login - GET
app.get('/admin-login', (req, res) => {
  res.render('admin-login', {
    error: req.query.error || '',
    message: req.query.message || '',
    admin: null
  });
});

// Admin Login - POST
app.post('/admin-login', (req, res) => {
  const { email, password } = req.body;
  const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@verifiedbpo.in';
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
  if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
    req.session.admin = { email };
    req.flash('success', 'Logged in successfully');
    res.redirect('/admin');
  } else {
    req.flash('error', 'Invalid credentials');
    res.redirect('/admin-login');
  }
});

// Admin login API (for AJAX)
app.post('/api/admin-login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@verifiedbpo.in';
    const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
    if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
      req.session.admin = { email };
      return res.json({ success: true, message: 'Login successful!' });
    }
    res.status(401).json({ success: false, message: 'Invalid credentials' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Login failed' });
  }
});

app.get('/admin-logout', (req, res) => {
  req.session.destroy();
  res.redirect('/');
});

// Admin dashboard
// Admin Dashboard
app.get('/admin', requireAdmin, async (req, res) => {
  try {
    const jobsSnapshot = await getDocs(collection(db, 'jobs'));
    const jobs = jobsSnapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    const postsSnapshot = await getDocs(collection(db, 'blogPosts'));
    const posts = postsSnapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    const totalViews = jobs.reduce((sum, j) => sum + (j.views || 0), 0);
    const totalCompanies = new Set(jobs.map(j => j.companyName)).size;

    const stats = {
      totalJobs: jobs.length,
      totalPosts: posts.length,
      totalCompanies,
      totalViews,
      totalClicks: jobs.reduce((sum, j) => sum + (j.clicks || 0), 0),
      avgViewsPerJob: jobs.length > 0 ? Math.round(totalViews / jobs.length) : 0
    };

    res.render('admin-dashboard', {
      admin: req.session.admin,
      stats
    });
  } catch (error) {
    console.error('Admin dashboard error:', error);
    res.render('admin-dashboard', {
      admin: req.session.admin,
      stats: { totalJobs: 0, totalPosts: 0, totalCompanies: 0, totalViews: 0, totalClicks: 0, avgViewsPerJob: 0 }
    });
  }
});

// Admin Jobs
app.get('/admin/jobs', requireAdmin, async (req, res) => {
  try {
    const q = query(collection(db, 'jobs'), orderBy('timestamp', 'desc'));
    const snapshot = await getDocs(q);
    const jobs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    res.render('admin-jobs', { jobs, admin: req.session.admin });
  } catch (error) {
    res.render('admin-jobs', { jobs: [], admin: req.session.admin, error: 'Error loading jobs' });
  }
});

app.get('/admin/jobs/add', requireAdmin, (req, res) => {
  res.render('admin-add-job', { admin: req.session.admin });
});

app.get('/admin/jobs/edit/:id', requireAdmin, async (req, res) => {
  try {
    const docSnap = await getDoc(doc(db, 'jobs', req.params.id));
    if (!docSnap.exists()) return res.status(404).render('error', { message: 'Job not found' });
    const job = { id: docSnap.id, ...docSnap.data() };
    job.hrNumber = job.hrNumberEncrypted ? decryptData(job.hrNumberEncrypted) : '';
    job.hrWhatsapp = job.hrWhatsappEncrypted ? decryptData(job.hrWhatsappEncrypted) : '';
    job.hrEmail = job.hrEmailEncrypted ? decryptData(job.hrEmailEncrypted) : '';
    res.render('admin-edit-job', { job, admin: req.session.admin });
  } catch (error) {
    res.status(500).render('error', { message: 'Error loading job' });
  }
});

// Admin Blog
app.get('/admin/blog', requireAdmin, async (req, res) => {
  try {
    const q = query(collection(db, 'blogPosts'), orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);
    const posts = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    res.render('admin-blog', { posts, admin: req.session.admin });
  } catch (error) {
    res.render('admin-blog', { posts: [], admin: req.session.admin, error: 'Error loading posts' });
  }
});

app.get('/admin/blog/add', requireAdmin, (req, res) => {
  res.render('admin-add-blog', { admin: req.session.admin });
});

app.get('/admin/blog/edit/:id', requireAdmin, async (req, res) => {
  try {
    const docSnap = await getDoc(doc(db, 'blogPosts', req.params.id));
    if (!docSnap.exists()) return res.status(404).render('error', { message: 'Post not found' });
    const post = { id: docSnap.id, ...docSnap.data() };
    res.render('admin-edit-blog', { post, admin: req.session.admin });
  } catch (error) {
    res.status(500).render('error', { message: 'Error loading post' });
  }
});

// Admin Walk-ins
app.get('/admin/walkins', requireAdmin, async (req, res) => {
  try {
    const snapshot = await getDocs(query(collection(db, 'walkins'), orderBy('dateTimestamp', 'desc')));
    const walkins = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    res.render('admin-walkins', { walkins, cities: CITIES, admin: req.session.admin });
  } catch (error) {
    res.render('admin-walkins', { walkins: [], cities: CITIES, admin: req.session.admin });
  }
});

app.get('/admin/walkins/add', requireAdmin, (req, res) => {
  res.render('admin-add-walkin', { cities: CITIES, admin: req.session.admin });
});

app.get('/admin/walkins/edit/:id', requireAdmin, async (req, res) => {
  try {
    const docSnap = await getDoc(doc(db, 'walkins', req.params.id));
    if (!docSnap.exists()) return res.status(404).render('error', { message: 'Walk-in not found' });
    const walkin = { id: docSnap.id, ...docSnap.data() };
    res.render('admin-edit-walkin', { walkin, cities: CITIES, admin: req.session.admin });
  } catch (error) {
    res.status(500).render('error', { message: 'Error loading walk-in' });
  }
});

// ===== API ROUTES =====

// Create job
app.post('/api/admin/jobs', requireAdmin, async (req, res) => {
  try {
    const { jobRole, companyName, workLocation, experience, qualification, package: pkg, skills, description, voiceType, shiftType, workMode, hrNumber, hrWhatsapp, hrEmail, applyLink } = req.body;
    if (!jobRole || !companyName || !workLocation || !description) {
      return res.status(400).json({ success: false, message: 'Required fields missing' });
    }
    const jobData = {
      jobRole, companyName, workLocation, experience: experience || 'Fresher',
      qualification: qualification || '', package: pkg || 'Competitive', skills: skills || '',
      description, voiceType: voiceType || 'voice', shiftType: shiftType || 'day',
      workMode: workMode || 'onsite', applyLink: applyLink || '',
      hrNumberEncrypted: hrNumber ? encryptData(hrNumber) : null,
      hrWhatsappEncrypted: hrWhatsapp ? encryptData(hrWhatsapp) : null,
      hrEmailEncrypted: hrEmail ? encryptData(hrEmail) : null,
      timestamp: new Date(), clicks: 0, views: 0
    };
    const docRef = await addDoc(collection(db, 'jobs'), jobData);
    cache.flushAll();
    res.json({ success: true, jobId: docRef.id, message: '✅ Job posted successfully!' });
  } catch (error) {
    console.error('Create job error:', error);
    res.status(500).json({ success: false, message: 'Error creating job' });
  }
});

// Update job
app.put('/api/admin/jobs/:id', requireAdmin, async (req, res) => {
  try {
    const { jobRole, companyName, workLocation, experience, qualification, package: pkg, skills, description, voiceType, shiftType, workMode, hrNumber, hrWhatsapp, hrEmail, applyLink } = req.body;
    const updateData = {
      jobRole, companyName, workLocation, experience: experience || 'Fresher',
      qualification: qualification || '', package: pkg || 'Competitive', skills: skills || '',
      description, voiceType: voiceType || 'voice', shiftType: shiftType || 'day',
      workMode: workMode || 'onsite', applyLink: applyLink || '',
      hrNumberEncrypted: hrNumber ? encryptData(hrNumber) : null,
      hrWhatsappEncrypted: hrWhatsapp ? encryptData(hrWhatsapp) : null,
      hrEmailEncrypted: hrEmail ? encryptData(hrEmail) : null,
      updatedAt: new Date()
    };
    await updateDoc(doc(db, 'jobs', req.params.id), updateData);
    cache.flushAll();
    res.json({ success: true, message: '✅ Job updated successfully!' });
  } catch (error) {
    console.error('Update job error:', error);
    res.status(500).json({ success: false, message: 'Error updating job' });
  }
});

// Delete job
app.delete('/api/admin/jobs/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'jobs', req.params.id));
    cache.flushAll();
    res.json({ success: true, message: '✅ Job deleted successfully!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error deleting job' });
  }
});

// Create blog post
app.post('/api/admin/blog', requireAdmin, async (req, res) => {
  try {
    const { title, category, content, excerpt, seoTitle, seoDescription, seoKeywords } = req.body;
    if (!title || !content || !category) return res.status(400).json({ success: false, message: 'Required fields missing' });
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const postData = {
      title, category, content, excerpt: excerpt || content.substring(0, 150), slug,
      seoTitle: seoTitle || title, seoDescription: seoDescription || excerpt || content.substring(0, 160),
      seoKeywords: seoKeywords || '', createdAt: new Date(), updatedAt: new Date(), views: 0
    };
    const docRef = await addDoc(collection(db, 'blogPosts'), postData);
    cache.flushAll();
    res.json({ success: true, postId: docRef.id, message: '✅ Blog post created!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error creating blog post' });
  }
});

// Update blog post
app.put('/api/admin/blog/:id', requireAdmin, async (req, res) => {
  try {
    const { title, category, content, excerpt, seoTitle, seoDescription, seoKeywords } = req.body;
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const updateData = {
      title, category, content, excerpt: excerpt || content.substring(0, 150), slug,
      seoTitle: seoTitle || title, seoDescription: seoDescription || excerpt || content.substring(0, 160),
      seoKeywords: seoKeywords || '', updatedAt: new Date()
    };
    await updateDoc(doc(db, 'blogPosts', req.params.id), updateData);
    cache.flushAll();
    res.json({ success: true, message: '✅ Blog post updated!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error updating blog post' });
  }
});

// Delete blog post
app.delete('/api/admin/blog/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'blogPosts', req.params.id));
    cache.flushAll();
    res.json({ success: true, message: '✅ Blog post deleted!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error deleting blog post' });
  }
});

// Create walk-in
app.post('/api/admin/walkin', requireAdmin, async (req, res) => {
  try {
    const data = req.body;
    data.dateTimestamp = new Date(data.date).getTime();
    data.slug = slugify(`${data.role}-${data.companyName}-${Date.now()}`, { lower: true });
    data.verified = data.verified === 'on';
    data.timestamp = Date.now();
    data.clicks = 0;
    await addDoc(collection(db, 'walkins'), data);
    cache.flushAll();
    res.json({ success: true, message: '✅ Walk-in added successfully!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error adding walk-in' });
  }
});

// Update walk-in
app.put('/api/admin/walkin/:id', requireAdmin, async (req, res) => {
  try {
    const data = req.body;
    data.dateTimestamp = new Date(data.date).getTime();
    data.slug = slugify(`${data.role}-${data.companyName}-${Date.now()}`, { lower: true });
    data.verified = data.verified === 'on';
    data.updatedAt = new Date();
    await updateDoc(doc(db, 'walkins', req.params.id), data);
    cache.flushAll();
    res.json({ success: true, message: '✅ Walk-in updated successfully!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error updating walk-in' });
  }
});

// Delete walk-in
app.delete('/api/admin/walkin/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'walkins', req.params.id));
    cache.flushAll();
    res.json({ success: true, message: '✅ Walk-in deleted!' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error deleting walk-in' });
  }
});

// ===== SITEMAP & ROBOTS =====
app.get('/sitemap.xml', async (req, res) => {
  const baseUrl = process.env.SITE_URL || 'https://verifiedbpo.com';
  const jobs = await getAllJobs();
  const posts = await getBlogPosts();
  const walkins = await getWalkins();
  let urls = [
    { loc: baseUrl, changefreq: 'daily', priority: 1.0 },
    { loc: `${baseUrl}/jobs`, changefreq: 'daily', priority: 0.9 },
    { loc: `${baseUrl}/blog`, changefreq: 'weekly', priority: 0.8 },
    { loc: `${baseUrl}/walk-in-jobs`, changefreq: 'daily', priority: 0.9 }
  ];
  jobs.forEach(job => urls.push({ loc: `${baseUrl}/job/${job.id}`, changefreq: 'weekly', priority: 0.8 }));
  posts.forEach(post => urls.push({ loc: `${baseUrl}/blog/${post.slug}`, changefreq: 'weekly', priority: 0.7 }));
  walkins.forEach(w => urls.push({ loc: `${baseUrl}/walk-in/${w.slug}`, changefreq: 'daily', priority: 0.8 }));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url><loc>${u.loc}</loc><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`).join('\n')}
</urlset>`;
  res.header('Content-Type', 'application/xml');
  res.send(xml);
});

app.get('/robots.txt', (req, res) => {
  const baseUrl = process.env.SITE_URL || 'https://verifiedbpo.com';
  res.send(`User-agent: *
Allow: /
Disallow: /admin
Sitemap: ${baseUrl}/sitemap.xml`);
});

// ===== CONTACT FORM API =====
app.post('/api/contact', async (req, res) => {
  try {
    const { name, email, message } = req.body;
    if (!name || !email || !message) return res.status(400).json({ success: false, message: 'All fields are required.' });
    console.log(`Contact from ${name} (${email}): ${message}`);
    res.json({ success: true, message: 'Message received. We\'ll get back to you soon.' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
});

// ===== ADMIN POST ROUTES (Traditional Form Submission) =====

// --- JOBS ---
app.post('/admin/jobs/add', requireAdmin, async (req, res) => {
  try {
    const data = req.body;
    data.createdAt = Date.now();
    data.timestamp = new Date();
    data.clicks = 0;
    data.views = 0;
    if (data.hrNumber) data.hrNumberEncrypted = encryptData(data.hrNumber);
    if (data.hrWhatsapp) data.hrWhatsappEncrypted = encryptData(data.hrWhatsapp);
    if (data.hrEmail) data.hrEmailEncrypted = encryptData(data.hrEmail);
    delete data.hrNumber; delete data.hrWhatsapp; delete data.hrEmail;
    await addDoc(collection(db, 'jobs'), data);
    cache.flushAll();
    req.flash('success', '✅ Job added successfully!');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error adding job');
    res.redirect('/admin/jobs/add');
  }
});

app.post('/admin/jobs/edit/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const data = req.body;
    if (data.hrNumber) data.hrNumberEncrypted = encryptData(data.hrNumber);
    if (data.hrWhatsapp) data.hrWhatsappEncrypted = encryptData(data.hrWhatsapp);
    if (data.hrEmail) data.hrEmailEncrypted = encryptData(data.hrEmail);
    delete data.hrNumber; delete data.hrWhatsapp; delete data.hrEmail;
    await updateDoc(doc(db, 'jobs', id), data);
    cache.flushAll();
    req.flash('success', '✅ Job updated!');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error updating job');
    res.redirect('/admin/jobs/edit/' + req.params.id);
  }
});

app.post('/admin/jobs/delete/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'jobs', req.params.id));
    cache.flushAll();
    req.flash('success', '✅ Job deleted!');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error deleting job');
    res.redirect('/admin/jobs');
  }
});

// --- BLOG ---
app.post('/admin/blog/add', requireAdmin, async (req, res) => {
  try {
    const data = req.body;
    data.slug = slugify(data.title, { lower: true });
    data.createdAt = new Date();
    data.updatedAt = new Date();
    data.views = 0;
    await addDoc(collection(db, 'blogPosts'), data);
    cache.flushAll();
    req.flash('success', '✅ Blog post added!');
    res.redirect('/admin/blog');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error adding blog');
    res.redirect('/admin/blog/add');
  }
});

app.post('/admin/blog/edit/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const data = req.body;
    data.slug = slugify(data.title, { lower: true });
    data.updatedAt = new Date();
    await updateDoc(doc(db, 'blogPosts', id), data);
    cache.flushAll();
    req.flash('success', '✅ Blog updated!');
    res.redirect('/admin/blog');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error updating blog');
    res.redirect('/admin/blog/edit/' + req.params.id);
  }
});

app.post('/admin/blog/delete/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'blogPosts', req.params.id));
    cache.flushAll();
    req.flash('success', '✅ Blog deleted!');
    res.redirect('/admin/blog');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error deleting blog');
    res.redirect('/admin/blog');
  }
});

// --- WALK-INS ---
app.post('/admin/walkins/add', requireAdmin, async (req, res) => {
  try {
    const data = req.body;
    data.dateTimestamp = new Date(data.date).getTime();
    data.slug = slugify(`${data.role}-${data.companyName}-${Date.now()}`, { lower: true });
    data.verified = data.verified === 'on';
    data.timestamp = Date.now();
    data.clicks = 0;
    await addDoc(collection(db, 'walkins'), data);
    cache.flushAll();
    req.flash('success', '✅ Walk-in added!');
    res.redirect('/admin/walkins');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error adding walk-in');
    res.redirect('/admin/walkins/add');
  }
});

app.post('/admin/walkins/edit/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const data = req.body;
    data.dateTimestamp = new Date(data.date).getTime();
    data.slug = slugify(`${data.role}-${data.companyName}-${Date.now()}`, { lower: true });
    data.verified = data.verified === 'on';
    data.updatedAt = new Date();
    await updateDoc(doc(db, 'walkins', id), data);
    cache.flushAll();
    req.flash('success', '✅ Walk-in updated!');
    res.redirect('/admin/walkins');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error updating walk-in');
    res.redirect('/admin/walkins/edit/' + req.params.id);
  }
});

app.post('/admin/walkins/delete/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'walkins', req.params.id));
    cache.flushAll();
    req.flash('success', '✅ Walk-in deleted!');
    res.redirect('/admin/walkins');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error deleting walk-in');
    res.redirect('/admin/walkins');
  }
});

// ===== 404 & ERROR HANDLERS =====
app.use((req, res) => {
  res.status(404).render('404', {
    meta: generateMeta('Page Not Found'),
    admin: req.session.admin || null
  });
});

app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).render('error', {
    message: 'Something went wrong! ' + err.message,
    admin: req.session.admin || null
  });
});
// Job detail
app.get('/job/:id', async (req, res) => {
  console.log('🔍 Job detail requested for ID:', req.params.id); // DEBUG
  try {
    const jobDoc = await getDoc(doc(db, 'jobs', req.params.id));
    if (!jobDoc.exists()) {
      console.log('❌ Job not found:', req.params.id);
      return res.status(404).render('404', {
        meta: generateMeta('Job Not Found'),
        currentPath: req.path,
        admin: req.session.admin || null
      });
    }

    const job = { id: jobDoc.id, ...jobDoc.data() };
    // Decrypt HR data if present
    if (job.hrNumberEncrypted) job.hrNumber = decryptData(job.hrNumberEncrypted);
    if (job.hrWhatsappEncrypted) job.hrWhatsapp = decryptData(job.hrWhatsappEncrypted);
    if (job.hrEmailEncrypted) job.hrEmail = decryptData(job.hrEmailEncrypted);

    const meta = generateMeta(
      `${job.jobRole} at ${job.companyName}`,
      `${job.jobRole} job at ${job.companyName} in ${job.workLocation}. ${(job.description || '').substring(0, 160)}`
    );
    const jobSchema = generateJobSchema(job);

    // Increment view count (optional)
    await updateDoc(doc(db, 'jobs', req.params.id), { views: increment(1) });

    console.log('✅ Rendering job detail for:', job.jobRole);
    res.render('job-detail', {
      job,
      similarJobs: [],
      meta,
      jobSchema: JSON.stringify(jobSchema),
      currentPath: `/job/${req.params.id}`,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Job detail error:', error);
    res.status(500).render('error', {
      message: 'Error loading job details',
      meta: generateMeta('Error'),
      admin: req.session.admin || null
    });
  }
});
// ===== START =====
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
  console.log(`📊 Admin: http://localhost:${PORT}/admin-login`);
});