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
const multer = require('multer');

// NEW: Import indexing service
const indexingService = require('./src/services/indexingService');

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
  increment,
  startAfter
} = require('firebase/firestore');

const app = express();

// ===== CACHE SETUP =====
const cache = new NodeCache({
  stdTTL: 300,
  checkperiod: 60,
  useClones: false
});

// ===== MULTER SETUP (for blog featured images) =====
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, 'public/uploads/')
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, 'blog-' + uniqueSuffix + path.extname(file.originalname));
  }
});
const upload = multer({ 
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    const filetypes = /jpeg|jpg|png|gif|webp/;
    const mimetype = filetypes.test(file.mimetype);
    const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
    if (mimetype && extname) return cb(null, true);
    cb(new Error('Only images are allowed'));
  }
});

// ===== MIDDLEWARE =====
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://www.google.com"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com"],
      imgSrc: ["'self'", "data:", "https:", "http://localhost:3001"],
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
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));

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

// ===== ENCRYPTION =====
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
const CITIES = [
  { name: 'Mumbai', slug: 'mumbai', state: 'Maharashtra' },
  { name: 'Bangalore', slug: 'bangalore', state: 'Karnataka' },
  { name: 'Pune', slug: 'pune', state: 'Maharashtra' },
  { name: 'Hyderabad', slug: 'hyderabad', state: 'Telangana' },
  { name: 'Chennai', slug: 'chennai', state: 'Tamil Nadu' },
  { name: 'Delhi', slug: 'delhi', state: 'Delhi' },
  { name: 'Kolkata', slug: 'kolkata', state: 'West Bengal' },
  { name: 'Ahmedabad', slug: 'ahmedabad', state: 'Gujarat' },
  { name: 'Noida', slug: 'noida', state: 'Uttar Pradesh' },
  { name: 'Gurgaon', slug: 'gurgaon', state: 'Haryana' }
];

function formatBlogDate(date) {
  if (!date) return 'Recent';
  let dateObj;
  if (typeof date === 'object' && date.toDate) {
    dateObj = date.toDate();
  } else {
    dateObj = new Date(date);
  }
  if (isNaN(dateObj.getTime())) return 'Recent';
  return dateObj.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatDate(dateString) {
  if (!dateString) return '';
  const date = new Date(dateString);
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

// FIXED: getWalkinStatus now uses endDateTimestamp
function getWalkinStatus(dateTimestamp, endDateTimestamp) {
  if (!dateTimestamp) return 'expired';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  
  const startDate = new Date(dateTimestamp);
  const startOnly = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  
  if (endDateTimestamp) {
    const endDate = new Date(endDateTimestamp);
    const endOnly = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    if (today >= startOnly && today <= endOnly) return 'today';
    if (today < startOnly) return 'upcoming';
    return 'expired';
  }
  
  if (today.getTime() === startOnly.getTime()) return 'today';
  if (today < startOnly) return 'upcoming';
  return 'expired';
}

function getDaysUntil(dateTimestamp, endDateTimestamp) {
  if (!dateTimestamp) return 'N/A';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startDate = new Date(dateTimestamp);
  const startOnly = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  
  let targetDate = startOnly;
  if (endDateTimestamp && today > startOnly) {
    const endDate = new Date(endDateTimestamp);
    targetDate = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
  }
  
  const diffTime = targetDate.getTime() - today.getTime();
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

// CHANGED: Enhanced job schema generation with all required fields
function generateJobSchema(job) {
  // Get datePosted from timestamp or createdAt
  let datePosted = new Date().toISOString();
  if (job.timestamp) {
    try {
      const d = new Date(job.timestamp);
      if (!isNaN(d.getTime())) datePosted = d.toISOString();
    } catch (e) {}
  } else if (job.createdAt) {
    try {
      const d = new Date(job.createdAt);
      if (!isNaN(d.getTime())) datePosted = d.toISOString();
    } catch (e) {}
  }

  // validThrough: use expiresAt if present, else +21 days from now
  const now = new Date();
  let validThrough = new Date(now.getTime() + 21 * 24 * 60 * 60 * 1000);
  if (job.expiresAt) {
    try {
      const d = new Date(job.expiresAt);
      if (!isNaN(d.getTime())) validThrough = d;
    } catch (e) {}
  }

  // Parse location into locality and region
  const locationParts = (job.workLocation || job.city || 'India').split(',').map(s => s.trim());
  const addressLocality = locationParts[0] || 'India';
  const addressRegion = locationParts.length > 1 ? locationParts[1] : '';

  // Build base schema
  const schema = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    "title": job.jobRole || job.role || 'Position Available',
    "description": (job.description || `${job.jobRole || job.role} position at ${job.companyName}`).replace(/<[^>]*>/g, '').substring(0, 5000),
    "hiringOrganization": {
      "@type": "Organization",
      "name": job.companyName || 'Company Name'
    },
    "jobLocation": {
      "@type": "Place",
      "address": {
        "@type": "PostalAddress",
        "addressLocality": addressLocality,
        "addressRegion": addressRegion,
        "addressCountry": "IN"
      }
    },
    "employmentType": job.jobType || "FULL_TIME",
    "datePosted": datePosted,
    "validThrough": validThrough.toISOString()   // NEW: always present
  };

  // Add baseSalary if package is present
  if (job.package) {
    // Try to extract numeric values
    const rangeMatch = job.package.match(/(\d+\.?\d*)\s*[-–]\s*(\d+\.?\d*)/);
    if (rangeMatch) {
      const minLakh = parseFloat(rangeMatch[1]);
      const maxLakh = parseFloat(rangeMatch[2]);
      schema.baseSalary = {
        "@type": "MonetaryAmount",
        "currency": "INR",
        "value": {
          "@type": "QuantitativeValue",
          "minValue": minLakh * 100000,
          "maxValue": maxLakh * 100000,
          "unitText": "YEAR"
        }
      };
    } else {
      const singleMatch = job.package.match(/(\d+\.?\d*)\s*(Lakh|Lac|L)/i);
      if (singleMatch) {
        const val = parseFloat(singleMatch[1]) * 100000;
        schema.baseSalary = {
          "@type": "MonetaryAmount",
          "currency": "INR",
          "value": {
            "@type": "QuantitativeValue",
            "value": val,
            "unitText": "YEAR"
          }
        };
      }
    }
  }

  return schema;
}

function generateBlogSchema(post) {
  let datePublished = new Date().toISOString();
  let dateModified = new Date().toISOString();
  
  if (post.createdAt) {
    try {
      const d = new Date(post.createdAt);
      if (!isNaN(d.getTime())) datePublished = d.toISOString();
    } catch (e) {}
  }
  if (post.updatedAt) {
    try {
      const d = new Date(post.updatedAt);
      if (!isNaN(d.getTime())) dateModified = d.toISOString();
    } catch (e) {}
  }

  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    "headline": post.title || '',
    "description": post.excerpt || (post.title ? post.title.substring(0, 160) : ''),
    "author": {
      "@type": "Person",
      "name": post.author || "VerifiedBPO Team"
    },
    "datePublished": datePublished,
    "dateModified": dateModified,
    "mainEntityOfPage": {
      "@type": "WebPage",
      "@id": process.env.SITE_URL + '/blog/' + post.slug
    }
  };
}

function requireAdmin(req, res, next) {
  if (!req.session.admin) {
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({ success: false, message: 'Unauthorized. Please login.' });
    }
    req.flash('error', 'Please login first');
    return res.redirect('/admin-login');
  }
  next();
}

// ===== DATABASE HELPERS =====
async function getJobs(filters = {}, page = 1, perPage = 20) {
  const cacheKey = `jobs_${JSON.stringify(filters)}_${page}_${perPage}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  try {
    let constraints = [];
    if (filters.city) {
      const cityObj = CITIES.find(c => c.slug === filters.city || c.name === filters.city);
      if (cityObj) constraints.push(where('workLocation', '==', cityObj.name));
    }
    if (filters.jobType) constraints.push(where('voiceType', '==', filters.jobType));
    if (filters.workMode) constraints.push(where('workMode', '==', filters.workMode));
    if (filters.shiftType) constraints.push(where('shiftType', '==', filters.shiftType));
    if (filters.company) constraints.push(where('companyName', '==', filters.company));
    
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
      const status = getWalkinStatus(data.dateTimestamp, data.endDateTimestamp);
      return {
        id: doc.id,
        ...data,
        status: status,
        daysUntil: getDaysUntil(data.dateTimestamp, data.endDateTimestamp),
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

function getReadingTime(content) {
  if (!content) return 1;
  const words = content.replace(/<[^>]*>/g, '').split(/\s+/).length;
  return Math.max(1, Math.ceil(words / 200));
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
      includeMatches: true,
      minMatchCharLength: 2,
      ignoreLocation: true,
      shouldSort: true,
      useExtendedSearch: true,
      distance: 100
    };
    const fuse = new Fuse(allJobs, options);
    const results = fuse.search(queryText, { limit: 30 });
    const searchResults = results.map(result => ({ ...result.item, _score: result.score, _matches: result.matches || [] }));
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
    const allJobsSnapshot = await getDocs(collection(db, 'jobs'));
    const totalJobs = allJobsSnapshot.size;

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
      jobs,
      totalJobs,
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
    const searchTerm = search || '';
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
      page: parseInt(page),
      pages: Math.ceil(total / 20) || 1,
      searchTerm: searchTerm,
      buildQueryString: (filters) => {
        const params = new URLSearchParams();
        Object.keys(filters).forEach(key => {
          if (filters[key] && filters[key] !== '') params.append(key, filters[key]);
        });
        return params.toString() ? '&' + params.toString() : '';
      }
    });
  } catch (error) {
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
    // CHANGED: use enhanced schema generator
    const jobSchema = generateJobSchema(job);

    await updateDoc(doc(db, 'jobs', req.params.id), { views: increment(1) });

    // Get similar jobs
    const similarResult = await getJobs({ city: job.city || job.workLocation }, 1, 5);

    res.render('job-detail', {
      job,
      similarJobs: similarResult.jobs || [],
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
    const { category } = req.query;
    let posts = await getBlogPosts();
    if (category) {
      posts = posts.filter(p => p.category === category);
    }
    const meta = generateMeta(
      'BPO Blog',
      'Latest insights, tips, and news about BPO jobs, career growth, and industry trends.'
    );
    const categories = [...new Set(posts.map(p => p.category).filter(Boolean))];
    res.render('blog', {
      posts,
      categories,
      selectedCategory: category || '',
      meta,
      currentPath: '/blog',
      admin: req.session.admin || null,
      formatBlogDate: formatBlogDate
    });
  } catch (error) {
    console.error('Blog error:', error);
    res.render('blog', {
      posts: [],
      categories: [],
      selectedCategory: '',
      meta: generateMeta('Blog'),
      admin: req.session.admin || null,
      formatBlogDate: formatBlogDate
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

    const allPosts = await getBlogPosts();
    const relatedPosts = allPosts
      .filter(p => p.id !== post.id && p.category === post.category)
      .slice(0, 3);

    await updateDoc(doc(db, 'blogPosts', post.id), { views: increment(1) });

    const blogSchema = generateBlogSchema(post);
    const readTime = getReadingTime(post.content);

    res.render('blog-post', {
      post: post,
      relatedPosts: relatedPosts,
      blogSchema: JSON.stringify(blogSchema),
      readTime: readTime,
      meta,
      currentPath: `/blog/${req.params.slug}`,
      admin: req.session.admin || null,
      formatBlogDate: formatBlogDate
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
      const weekLater = new Date(now);
      weekLater.setDate(now.getDate() + 7);
      filtered = filtered.filter(w => {
        const start = new Date(w.dateTimestamp);
        const end = w.endDateTimestamp ? new Date(w.endDateTimestamp) : start;
        return start <= weekLater && end >= now;
      });
    } else if (selectedTimeframe === 'month') {
      const now = new Date();
      const monthLater = new Date(now);
      monthLater.setMonth(now.getMonth() + 1);
      filtered = filtered.filter(w => {
        const start = new Date(w.dateTimestamp);
        const end = w.endDateTimestamp ? new Date(w.endDateTimestamp) : start;
        return start <= monthLater && end >= now;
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
    walkIn.status = getWalkinStatus(walkIn.dateTimestamp, walkIn.endDateTimestamp);
    walkIn.daysUntil = getDaysUntil(walkIn.dateTimestamp, walkIn.endDateTimestamp);
    walkIn.formattedDate = formatDate(walkIn.date);
    walkIn.formattedEndDate = walkIn.endDateTimestamp ? formatDate(walkIn.endDateTimestamp) : null;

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

// ===== PROGRAMMATIC SEO PAGES =====

// City pages
app.get('/jobs/in/:city', async (req, res) => {
  try {
    const citySlug = req.params.city;
    const city = CITIES.find(c => c.slug === citySlug);
    if (!city) {
      return res.status(404).render('404', { meta: generateMeta('City Not Found'), admin: req.session.admin || null });
    }
    const result = await getJobs({ city: city.name }, 1, 20);
    const meta = generateMeta(
      `BPO Jobs in ${city.name}`,
      `Find latest BPO jobs in ${city.name}. Voice and non-voice opportunities available.`
    );
    const companies = await getCompanies();
    res.render('jobs', {
      jobs: result.jobs,
      total: result.total,
      cities: CITIES,
      companies,
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational'],
      currentFilters: { city: city.name },
      meta,
      currentPath: `/jobs/in/${citySlug}`,
      admin: req.session.admin || null,
      page: 1,
      pages: 1,
      searchTerm: ''
    });
  } catch (error) {
    console.error('City jobs error:', error);
    res.status(500).render('error', { message: 'Error loading city jobs', meta: generateMeta('Error'), admin: req.session.admin || null });
  }
});

// Category pages
app.get('/jobs/category/:category', async (req, res) => {
  try {
    const category = req.params.category;
    const validCategories = ['voice', 'non-voice', 'semi-voice'];
    if (!validCategories.includes(category)) {
      return res.status(404).render('404', { meta: generateMeta('Category Not Found'), admin: req.session.admin || null });
    }
    const result = await getJobs({ jobType: category }, 1, 20);
    const meta = generateMeta(
      `${category.charAt(0).toUpperCase() + category.slice(1)} BPO Jobs`,
      `Find ${category} BPO jobs with direct HR contact. Apply now.`
    );
    const companies = await getCompanies();
    res.render('jobs', {
      jobs: result.jobs,
      total: result.total,
      cities: CITIES,
      companies,
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational'],
      currentFilters: { jobType: category },
      meta,
      currentPath: `/jobs/category/${category}`,
      admin: req.session.admin || null,
      page: 1,
      pages: 1,
      searchTerm: ''
    });
  } catch (error) {
    console.error('Category jobs error:', error);
    res.status(500).render('error', { message: 'Error loading category jobs', meta: generateMeta('Error'), admin: req.session.admin || null });
  }
});

// Company pages
app.get('/jobs/company/:companySlug', async (req, res) => {
  try {
    const companySlug = req.params.companySlug;
    const allJobs = await getAllJobs();
    const companyName = allJobs.find(job => 
      slugify(job.companyName, { lower: true }) === companySlug
    )?.companyName;
    if (!companyName) {
      return res.status(404).render('404', { meta: generateMeta('Company Not Found'), admin: req.session.admin || null });
    }
    const result = await getJobs({ company: companyName }, 1, 20);
    const meta = generateMeta(
      `Jobs at ${companyName}`,
      `Find BPO jobs at ${companyName}. Direct HR contact. Apply now.`
    );
    const companies = await getCompanies();
    res.render('jobs', {
      jobs: result.jobs,
      total: result.total,
      cities: CITIES,
      companies,
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational'],
      currentFilters: { company: companyName },
      meta,
      currentPath: `/jobs/company/${companySlug}`,
      admin: req.session.admin || null,
      page: 1,
      pages: 1,
      searchTerm: ''
    });
  } catch (error) {
    console.error('Company jobs error:', error);
    res.status(500).render('error', { message: 'Error loading company jobs', meta: generateMeta('Error'), admin: req.session.admin || null });
  }
});

// ===== RSS FEED (NEW) =====
app.get('/jobs.rss', async (req, res) => {
  try {
    const q = query(collection(db, 'jobs'), orderBy('timestamp', 'desc'), limit(100));
    const snapshot = await getDocs(q);
    const jobs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.header('Content-Type', 'application/rss+xml');
    res.render('rss', { jobs });
  } catch (error) {
    console.error('RSS generation error:', error);
    res.status(500).send('Error generating RSS feed');
  }
});

// ===== ADMIN ROUTES =====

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
    const { search } = req.query;
    let jobs = [];
    const q = query(collection(db, 'jobs'), orderBy('timestamp', 'desc'));
    const snapshot = await getDocs(q);
    jobs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    if (search) {
      const searchLower = search.toLowerCase();
      jobs = jobs.filter(job => 
        job.jobRole?.toLowerCase().includes(searchLower) ||
        job.companyName?.toLowerCase().includes(searchLower) ||
        job.workLocation?.toLowerCase().includes(searchLower)
      );
    }
    res.render('admin-jobs', { jobs, admin: req.session.admin, search: search || '' });
  } catch (error) {
    res.render('admin-jobs', { jobs: [], admin: req.session.admin, error: 'Error loading jobs', search: '' });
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
    const { search } = req.query;
    let posts = await getBlogPosts();
    if (search) {
      const searchLower = search.toLowerCase();
      posts = posts.filter(post => 
        post.title?.toLowerCase().includes(searchLower) ||
        post.category?.toLowerCase().includes(searchLower)
      );
    }
    res.render('admin-blog', { posts, admin: req.session.admin, search: search || '' });
  } catch (error) {
    res.render('admin-blog', { posts: [], admin: req.session.admin, error: 'Error loading posts', search: '' });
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
    const { search } = req.query;
    const snapshot = await getDocs(query(collection(db, 'walkins'), orderBy('dateTimestamp', 'desc')));
    let walkins = snapshot.docs.map(d => {
      const data = d.data();
      const status = getWalkinStatus(data.dateTimestamp, data.endDateTimestamp);
      return { 
        id: d.id, 
        ...data, 
        status: status,
        formattedDate: formatDate(data.date),
        daysUntil: getDaysUntil(data.dateTimestamp, data.endDateTimestamp)
      };
    });
    if (search) {
      const searchLower = search.toLowerCase();
      walkins = walkins.filter(w => 
        w.title?.toLowerCase().includes(searchLower) ||
        w.companyName?.toLowerCase().includes(searchLower) ||
        w.city?.toLowerCase().includes(searchLower)
      );
    }
    res.render('admin-walkins', { walkins, cities: CITIES, admin: req.session.admin, search: search || '' });
  } catch (error) {
    console.error('Admin walkins error:', error);
    res.render('admin-walkins', { walkins: [], cities: CITIES, admin: req.session.admin, search: '' });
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

// ===== ADMIN POST ROUTES =====

// --- JOBS ---
app.post('/admin/jobs/add', requireAdmin, async (req, res) => {
  try {
    const data = req.body;
    data.createdAt = Date.now();
    data.timestamp = new Date();
    data.clicks = 0;
    data.views = 0;
    // NEW: set expiresAt to 21 days from now if not provided
    if (!data.expiresAt) {
      data.expiresAt = new Date(Date.now() + 21 * 24 * 60 * 60 * 1000).toISOString();
    }
    if (data.hrNumber) data.hrNumberEncrypted = encryptData(data.hrNumber);
    if (data.hrWhatsapp) data.hrWhatsappEncrypted = encryptData(data.hrWhatsapp);
    if (data.hrEmail) data.hrEmailEncrypted = encryptData(data.hrEmail);
    delete data.hrNumber; delete data.hrWhatsapp; delete data.hrEmail;
    const docRef = await addDoc(collection(db, 'jobs'), data);
    cache.flushAll();
    req.flash('success', '✅ Job added successfully!');

    // NEW: Notify Google Indexing API
    const jobUrl = `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${docRef.id}`;
    await indexingService.notifyJobPublished(jobUrl);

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
    // NEW: ensure expiresAt is set
    if (!data.expiresAt) {
      data.expiresAt = new Date(Date.now() + 21 * 24 * 60 * 60 * 1000).toISOString();
    }
    if (data.hrNumber) data.hrNumberEncrypted = encryptData(data.hrNumber);
    if (data.hrWhatsapp) data.hrWhatsappEncrypted = encryptData(data.hrWhatsapp);
    if (data.hrEmail) data.hrEmailEncrypted = encryptData(data.hrEmail);
    delete data.hrNumber; delete data.hrWhatsapp; delete data.hrEmail;
    await updateDoc(doc(db, 'jobs', id), data);
    cache.flushAll();
    req.flash('success', '✅ Job updated!');

    // NEW: Notify Google of update
    const jobUrl = `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${id}`;
    await indexingService.notifyJobPublished(jobUrl);

    res.redirect('/admin/jobs');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error updating job');
    res.redirect('/admin/jobs/edit/' + req.params.id);
  }
});

app.post('/admin/jobs/delete/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    // NEW: Notify Google of deletion before deleting
    const jobUrl = `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${id}`;
    await indexingService.notifyJobDeleted(jobUrl);

    await deleteDoc(doc(db, 'jobs', id));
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
app.post('/admin/blog/add', requireAdmin, upload.single('featuredImage'), async (req, res) => {
  try {
    const data = req.body;
    data.slug = slugify(data.title, { lower: true });
    data.createdAt = new Date();
    data.updatedAt = new Date();
    data.views = 0;
    if (req.file) {
      data.featuredImage = '/uploads/' + req.file.filename;
    }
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

app.post('/admin/blog/edit/:id', requireAdmin, upload.single('featuredImage'), async (req, res) => {
  try {
    const id = req.params.id;
    const data = req.body;
    data.slug = slugify(data.title, { lower: true });
    data.updatedAt = new Date();
    if (req.file) {
      data.featuredImage = '/uploads/' + req.file.filename;
    }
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
    if (data.endDate) {
      data.endDateTimestamp = new Date(data.endDate).getTime();
    } else {
      data.endDateTimestamp = null;
    }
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
    if (data.endDate) {
      data.endDateTimestamp = new Date(data.endDate).getTime();
    } else {
      data.endDateTimestamp = null;
    }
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

<<<<<<< HEAD
// ===== SITEMAP (CACHED & OPTIMIZED) =====
// Sitemap cache variables
let sitemapCache = null;
let sitemapCacheTime = 0;
const SITEMAP_CACHE_TTL = 60 * 60 * 1000; // 1 hour

=======
// ===== BATCH INDEXING ENDPOINT (NEW) =====
app.post('/admin/request-indexing', requireAdmin, async (req, res) => {
  try {
    const snapshot = await getDocs(collection(db, 'jobs'));
    const urls = snapshot.docs.map(doc =>
      `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${doc.id}`
    );
    let count = 0;
    for (const url of urls) {
      await indexingService.notifyJobPublished(url);
      count++;
      // Rate limit: 1 request per second (Google limit is 200/day)
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    req.flash('success', `✅ Indexing requested for ${count} jobs.`);
    res.redirect('/admin');
  } catch (error) {
    console.error('Batch indexing error:', error);
    req.flash('error', 'Error during batch indexing.');
    res.redirect('/admin');
  }
});

// ===== SITEMAP =====
>>>>>>> 56a4759 (implemented fucking google job board integration)
app.get('/sitemap.xml', async (req, res) => {
  try {
    const baseUrl = process.env.SITE_URL || 'https://verifiedbpo.com';

<<<<<<< HEAD
    // Check cache
    const now = Date.now();
    if (sitemapCache && (now - sitemapCacheTime) < SITEMAP_CACHE_TTL) {
      res.header('Content-Type', 'application/xml');
      return res.send(sitemapCache);
    }

    // Fetch data with timeouts and fallbacks
    const fetchWithTimeout = (promise, fallback, timeoutMs = 5000) => {
      return Promise.race([
        promise,
        new Promise((resolve) => setTimeout(() => resolve(fallback), timeoutMs))
      ]).catch(() => fallback);
    };

    const [jobs, posts, walkins, companies] = await Promise.all([
      fetchWithTimeout(getAllJobs(), [], 4000),
      fetchWithTimeout(getBlogPosts(), [], 3000),
      fetchWithTimeout(getWalkins(), [], 3000),
      fetchWithTimeout(getCompanies(), [], 2000)
    ]);
=======
  CITIES.forEach(city => {
    urls.push({ loc: `${baseUrl}/jobs/in/${city.slug}`, changefreq: 'daily', priority: 0.8 });
  });

  ['voice', 'non-voice', 'semi-voice'].forEach(cat => {
    urls.push({ loc: `${baseUrl}/jobs/category/${cat}`, changefreq: 'daily', priority: 0.8 });
  });

  const companies = await getCompanies();
  companies.slice(0, 20).forEach(company => {
    const slug = slugify(company, { lower: true });
    urls.push({ loc: `${baseUrl}/jobs/company/${slug}`, changefreq: 'weekly', priority: 0.7 });
  });
>>>>>>> 56a4759 (implemented fucking google job board integration)

    // Static pages
    let urls = [
      { loc: baseUrl, changefreq: 'daily', priority: 1.0 },
      { loc: `${baseUrl}/jobs`, changefreq: 'daily', priority: 0.9 },
      { loc: `${baseUrl}/blog`, changefreq: 'weekly', priority: 0.8 },
      { loc: `${baseUrl}/walk-in-jobs`, changefreq: 'daily', priority: 0.9 },
      { loc: `${baseUrl}/about`, changefreq: 'monthly', priority: 0.5 },
      { loc: `${baseUrl}/contact`, changefreq: 'monthly', priority: 0.5 }
    ];

    // Jobs (limit to 500)
    const jobsLimited = jobs.slice(0, 500);
    jobsLimited.forEach(job => {
      urls.push({
        loc: `${baseUrl}/job/${job.id}`,
        changefreq: 'weekly',
        priority: 0.8,
        lastmod: job.timestamp ? new Date(job.timestamp).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]
      });
    });

    // Blogs (limit to 100)
    const postsLimited = posts.slice(0, 100);
    postsLimited.forEach(post => {
      urls.push({
        loc: `${baseUrl}/blog/${post.slug}`,
        changefreq: 'weekly',
        priority: 0.7,
        lastmod: post.updatedAt ? new Date(post.updatedAt).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]
      });
    });

    // Walk-ins
    walkins.forEach(w => {
      urls.push({
        loc: `${baseUrl}/walk-in/${w.slug}`,
        changefreq: 'daily',
        priority: 0.8,
        lastmod: new Date().toISOString().split('T')[0]
      });
    });

    // City pages
    CITIES.forEach(city => {
      urls.push({ loc: `${baseUrl}/jobs/in/${city.slug}`, changefreq: 'daily', priority: 0.8 });
    });

    // Category pages
    ['voice', 'non-voice', 'semi-voice'].forEach(cat => {
      urls.push({ loc: `${baseUrl}/jobs/category/${cat}`, changefreq: 'daily', priority: 0.8 });
    });

    // Company pages (top 20)
    const companiesLimited = companies.slice(0, 20);
    companiesLimited.forEach(company => {
      const slug = slugify(company, { lower: true });
      urls.push({ loc: `${baseUrl}/jobs/company/${slug}`, changefreq: 'weekly', priority: 0.7 });
    });

    // Build XML
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>${u.loc}</loc>
    ${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n')}
</urlset>`;

    // Cache
    sitemapCache = xml;
    sitemapCacheTime = now;

    res.header('Content-Type', 'application/xml');
    res.send(xml);
  } catch (error) {
    console.error('Sitemap error:', error);
    // Fallback minimal sitemap
    const baseUrl = process.env.SITE_URL || 'https://verifiedbpo.com';
    const fallbackXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseUrl}</loc><changefreq>daily</changefreq><priority>1.0</priority></url>
  <url><loc>${baseUrl}/jobs</loc><changefreq>daily</changefreq><priority>0.9</priority></url>
  <url><loc>${baseUrl}/blog</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>${baseUrl}/walk-in-jobs</loc><changefreq>daily</changefreq><priority>0.9</priority></url>
</urlset>`;
    res.header('Content-Type', 'application/xml');
    res.status(200).send(fallbackXml);
  }
});

// ===== ROBOTS.TXT =====
app.get('/robots.txt', (req, res) => {
  const baseUrl = process.env.SITE_URL || 'https://verifiedbpo.com';
  res.send(`User-agent: *
Allow: /
Disallow: /admin
Disallow: /admin-login
Disallow: /api/
Disallow: /admin/
Sitemap: ${baseUrl}/sitemap.xml
Host: ${baseUrl}`);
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

// Search suggestions API
app.get('/api/search-suggestions', async (req, res) => {
  try {
    const query = req.query.q || '';
    if (query.length < 2) return res.json([]);
    const allJobs = await getAllJobs();
    const options = {
      keys: ['jobRole', 'companyName'],
      threshold: 0.4,
      limit: 6,
      includeScore: true
    };
    const fuse = new Fuse(allJobs, options);
    const results = fuse.search(query);
    const suggestions = results.map(r => ({
      id: r.item.id,
      jobRole: r.item.jobRole,
      companyName: r.item.companyName
    }));
    res.json(suggestions);
  } catch (error) {
    console.error('Suggestions error:', error);
    res.status(500).json([]);
  }
});

// Track walk-in click
app.post('/api/track-walkin-click', async (req, res) => {
  try {
    const { slug, action } = req.body;
    const q = query(collection(db, 'walkins'), where('slug', '==', slug));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      await updateDoc(doc(db, 'walkins', snapshot.docs[0].id), { clicks: increment(1) });
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

// Track share
app.post('/api/track-share', async (req, res) => {
  try {
    const { slug, platform } = req.body;
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

// Track filter
app.post('/api/track-filter', async (req, res) => {
  res.json({ success: true });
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

// ===== START =====
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ Server running on http://localhost:${PORT}`);
  console.log(`📊 Admin: http://localhost:${PORT}/admin-login`);
});

module.exports = app;
