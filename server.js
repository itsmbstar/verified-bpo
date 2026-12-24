const express = require('express');
const path = require('path');
const fs = require('fs');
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
const { sanitizeHtml } = require('./src/utils/htmlSanitizer');
const { prepareBlogContent } = require('./src/utils/markdownToHtml');

// Indexing service (Google Indexing API)
const indexingService = require('./src/services/indexingService');

dotenv.config();

// Production must never boot with sample or fallback credentials.
if (process.env.NODE_ENV === 'production') {
  const required = ['SESSION_SECRET', 'ENCRYPTION_KEY', 'ADMIN_PASSWORD', 'SITE_URL', 'FIREBASE_API_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_STORAGE_BUCKET', 'FIREBASE_MESSAGING_SENDER_ID', 'FIREBASE_APP_ID'];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');
  if (process.env.ENCRYPTION_KEY.length < 32 || process.env.ENCRYPTION_KEY === 'default-encryption-key-change-this') throw new Error('ENCRYPTION_KEY must be a strong, explicitly configured production secret.');
  if (process.env.ADMIN_PASSWORD.length < 16 || process.env.ADMIN_PASSWORD === 'admin123') throw new Error('ADMIN_PASSWORD must be at least 16 characters and not the sample password.');
  if (!/^https:\/\//i.test(process.env.SITE_URL)) throw new Error('SITE_URL must be an HTTPS origin in production.');
}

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
const uploadDirectory = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadDirectory, { recursive: true });
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDirectory);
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
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://www.google.com"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com"],
      imgSrc: ["'self'", "data:", "https:", "http://localhost:3001"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
      connectSrc: ["'self'", "https://firestore.googleapis.com"]
    }
  }
}));

app.set('trust proxy', 1);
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
  secret: process.env.SESSION_SECRET || 'verifiedbpo-development-only-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 24 * 60 * 60 * 1000, httpOnly: true }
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
  res.locals.siteUrl = process.env.SITE_URL || 'https://www.verifiedbpo.com';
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
  console.log('âœ… Firebase initialized');
} catch (error) {
  console.error('âŒ Firebase error:', error);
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

// CITIES: added Navi Mumbai + Thane (present in your GSC top queries)
const CITIES = [
  { name: 'Mumbai', slug: 'mumbai', state: 'Maharashtra' },
  { name: 'Navi Mumbai', slug: 'navi-mumbai', state: 'Maharashtra' },
  { name: 'Thane', slug: 'thane', state: 'Maharashtra' },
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

// ===== SAFE DATE PARSERS (handles Firestore Timestamp, JS Date, ISO string, epoch number) =====
function toSafeDate(value) {
  if (!value) return null;
  try {
    let d = null;
    if (typeof value.toDate === 'function') d = value.toDate();
    else if (value instanceof Date) d = value;
    else if (typeof value === 'number') d = new Date(value);
    else if (typeof value === 'string') d = new Date(value);
    else if (typeof value === 'object' && typeof value.seconds === 'number') d = new Date(value.seconds * 1000);
    if (!d || isNaN(d.getTime())) return null;
    return d;
  } catch (e) {
    return null;
  }
}

function toSafeISODate(value) {
  const d = toSafeDate(value);
  return d ? d.toISOString().split('T')[0] : null;
}

// ===== CITY + PIN DERIVATION =====
// Jobs store full addresses in workLocation ("Mumbai, Maharashtra, India").
// Querying where('workLocation', '==', 'Mumbai') fails on these.
function deriveCity(workLocation) {
  if (!workLocation) return null;
  const loc = String(workLocation).toLowerCase();
  const sortedCities = [...CITIES].sort((a, b) => b.name.length - a.name.length);
  for (const city of sortedCities) {
    if (loc.includes(city.name.toLowerCase())) return city.name;
  }
  return null;
}

function derivePostalCode(workLocation) {
  if (!workLocation) return null;
  const match = String(workLocation).match(/\b(\d{6})\b/);
  return match ? match[1] : null;
}

function generateMeta(title, description, keywords = '') {

  return {
    title: title ? `${title} | VerifiedBPO` : 'VerifiedBPO - Find BPO Jobs in India',
    description: description || 'Find latest BPO jobs, call center jobs, and walk-in interviews in India. Verified by professionals.',
    keywords: keywords || 'BPO jobs, call center jobs, voice process, non-voice jobs, work from home'
  };
}

// ===== GOOGLE JOBPOSTING SCHEMA (FULL REPLACEMENT) =====
// Fixes: employmentType enum, LPA parsing, streetAddress, postalCode, baseSalary,
// identifier, directApply, jobLocationType for WFH/hybrid.
function generateJobSchema(job) {
  // Use recorded dates only; do not manufacture posting or expiry dates.
  const datePostedObj = toSafeDate(job.timestamp) || toSafeDate(job.createdAt);
  const datePosted = datePostedObj ? datePostedObj.toISOString() : null;
  const dateModifiedObj = toSafeDate(job.updatedAt) || toSafeDate(job.lastVerifiedAt) || datePostedObj;
  const dateModified = dateModifiedObj ? dateModifiedObj.toISOString() : null;
  const validThrough = toSafeDate(job.expiresAt || job.validThrough || job.expiryDate);
  const status = String(job.status || job.jobStatus || '').toLowerCase();
  if (['expired', 'closed', 'inactive', 'archived', 'deleted'].includes(status) ||
      (validThrough && validThrough.getTime() < Date.now())) return null;

  // Location parsing
  const locationStr = String(job.workLocation || job.city || 'India').trim();
  const locationParts = locationStr.split(',').map(s => s.trim()).filter(Boolean);
  const addressLocality = locationParts[0] || job.city || 'India';
  const addressRegion = locationParts[1] || '';

  // Employment type â€” schema.org valid enums
  const employmentTypeMap = {
    'full_time': 'FULL_TIME',
    'full-time': 'FULL_TIME',
    'fulltime': 'FULL_TIME',
    'full time': 'FULL_TIME',
    'part_time': 'PART_TIME',
    'part-time': 'PART_TIME',
    'parttime': 'PART_TIME',
    'part time': 'PART_TIME',
    'contract': 'CONTRACTOR',
    'contractor': 'CONTRACTOR',
    'temporary': 'TEMPORARY',
    'internship': 'INTERN',
    'intern': 'INTERN',
    'volunteer': 'VOLUNTEER',
    'per_diem': 'PER_DIEM',
    'per-diem': 'PER_DIEM',
    'other': 'OTHER'
  };
  const jtRaw = String(job.jobType || 'FULL_TIME').toLowerCase().trim();
  const employmentType = employmentTypeMap[jtRaw] || 'FULL_TIME';

    // Salary parser â€” handles "2-3 LPA", "2.5 Lakh", "30k", "25000", "16,000 â€“ â‚¹18,000 in-hand per month"
  function parseSalary(pkg) {
    if (!pkg) return null;
    const s = String(pkg).toLowerCase().replace(/[â‚¹$,]/g, '').replace(/\s+/g, ' ').trim();
    const isPerMonth = /per\s*month|monthly|in-hand|\/\s*mo\b|pm\b/i.test(pkg);
    const isPerYear = /per\s*year|yearly|annual|\bpa\b|lpa|lakh/i.test(pkg);

    // Range match: "16000 18000", "2-3 lpa", "16k 18k"
    let m = s.match(/(\d+\.?\d*)\s*(?:-|to|â€“)\s*(\d+\.?\d*)\s*(lpa|lakhs?|lacs?|l|k|thousand)?/i);
    if (m) {
      const min = parseFloat(m[1]);
      const max = parseFloat(m[2]);
      const unitRaw = (m[3] || '').toLowerCase();
      if (['lpa', 'lakh', 'lakhs', 'lac', 'lacs', 'l'].includes(unitRaw)) {
        return { minValue: Math.round(min * 100000), maxValue: Math.round(max * 100000), unitText: 'YEAR' };
      }
      if (['k', 'thousand'].includes(unitRaw)) {
        return { minValue: Math.round(min * 1000), maxValue: Math.round(max * 1000), unitText: 'MONTH' };
      }
      if (isPerMonth) return { minValue: Math.round(min), maxValue: Math.round(max), unitText: 'MONTH' };
      if (isPerYear) return { minValue: Math.round(min * 100000), maxValue: Math.round(max * 100000), unitText: 'YEAR' };
      // Fallback: assume raw rupees monthly
      return { minValue: Math.round(min), maxValue: Math.round(max), unitText: 'MONTH' };
    }

    // Single match
    m = s.match(/(\d+\.?\d*)\s*(lpa|lakhs?|lacs?|l|k|thousand)?/i);
    if (m) {
      const val = parseFloat(m[1]);
      const unitRaw = (m[2] || '').toLowerCase();
      if (['lpa', 'lakh', 'lakhs', 'lac', 'lacs', 'l'].includes(unitRaw)) {
        return { value: Math.round(val * 100000), unitText: 'YEAR' };
      }
      if (['k', 'thousand'].includes(unitRaw)) {
        return { value: Math.round(val * 1000), unitText: 'MONTH' };
      }
      if (isPerMonth || (val > 0 && val < 100000)) {
        return { value: Math.round(val), unitText: 'MONTH' };
      }
    }
    return null;
  }
  const salaryData = parseSalary(job.package);

  // Build schema
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    'title': job.jobRole || job.role || 'Position Available',
    'description': String(job.description || `${job.jobRole || job.role} position at ${job.companyName}`)
      .replace(/<[^>]*>/g, '')
      .substring(0, 5000),
      ...(datePosted ? { 'datePosted': datePosted } : {}),
    ...(dateModified ? { 'dateModified': dateModified } : {}),
    ...(validThrough ? { 'validThrough': validThrough.toISOString() } : {}),
    'employmentType': employmentType,
    'identifier': {
      '@type': 'PropertyValue',
      'name': job.companyName || 'VerifiedBPO',
      'value': String(job.id || 'unknown')
    },
    'directApply': true,
    'hiringOrganization': {
      '@type': 'Organization',
      'name': job.companyName || 'Company Name',
      'sameAs': job.companyWebsite || process.env.SITE_URL || 'https://www.verifiedbpo.com'
    },
    'jobLocation': {
      '@type': 'Place',
      'address': {
        '@type': 'PostalAddress',
        'streetAddress': job.streetAddress || locationStr,
        'addressLocality': addressLocality,
        'addressRegion': addressRegion,
        'addressCountry': 'IN'
      }
    }
  };

  if (job.postalCode) {
    schema.jobLocation.address.postalCode = String(job.postalCode);
  }

  if (salaryData) {
    schema.baseSalary = {
      '@type': 'MonetaryAmount',
      'currency': job.currency || 'INR',
      'value': { '@type': 'QuantitativeValue', 'unitText': salaryData.unitText }
    };
    if (salaryData.minValue != null) {
      schema.baseSalary.value.minValue = salaryData.minValue;
      schema.baseSalary.value.maxValue = salaryData.maxValue;
    } else {
      schema.baseSalary.value.value = salaryData.value;
    }
  }

  const modeLower = String(job.workMode || '').toLowerCase();
  const isRemote = modeLower === 'wfh' || modeLower === 'remote';
  const isHybrid = modeLower === 'hybrid';
  if (isRemote || isHybrid) {
    schema.jobLocationType = 'TELECOMMUTE';
    schema.applicantLocationRequirements = { '@type': 'Country', 'name': 'India' };
  }

  return schema;
}

function parseBlogFaqs(value) {
  if (Array.isArray(value)) {
    return value.filter(item => item && typeof item.question === 'string' && typeof item.answer === 'string')
      .map(item => ({ question: item.question.trim().slice(0, 300), answer: item.answer.trim().slice(0, 2000) }))
      .filter(item => item.question && item.answer).slice(0, 15);
  }
  return String(value || '').split(/\r?\n/).map(line => {
    const splitAt = line.indexOf('|');
    if (splitAt < 1) return null;
    return {
      question: line.slice(0, splitAt).trim().slice(0, 300),
      answer: line.slice(splitAt + 1).trim().slice(0, 2000)
    };
  }).filter(item => item && item.question && item.answer).slice(0, 15);
}

function generateBlogSchema(post) {
  const siteUrl = (process.env.SITE_URL || 'https://www.verifiedbpo.com').replace(/\/$/, '');
  const created = toSafeDate(post.createdAt);
  const updated = toSafeDate(post.updatedAt);
  const articleUrl = `${siteUrl}/blog/${post.slug}`;
  const wordCount = String(post.content || '').replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    'headline': String(post.title || '').slice(0, 110),
    'description': String(post.excerpt || post.seoDescription || post.title || '').slice(0, 300),
    'author': {
      '@type': (!post.author || post.author === 'VerifiedBPO Team') ? 'Organization' : 'Person',
      'name': post.author || 'VerifiedBPO Team',
      'worksFor': { '@type': 'Organization', 'name': 'VerifiedBPO', 'url': siteUrl }
    },
    'publisher': {
      '@type': 'Organization',
      'name': 'VerifiedBPO',
      'url': siteUrl,
      'logo': { '@type': 'ImageObject', 'url': `${siteUrl}/VERIFIEDBPO.png` }
    },
    'mainEntityOfPage': { '@type': 'WebPage', '@id': articleUrl },
    'url': articleUrl,
    'inLanguage': 'en-IN',
    'articleSection': String(post.category || 'BPO Careers').slice(0, 100),
    'wordCount': wordCount
  };
  if (created) schema.datePublished = created.toISOString();
  if (updated || created) schema.dateModified = (updated || created).toISOString();
  if (post.featuredImage) {
    const imageUrl = /^https:\/\//i.test(post.featuredImage)
      ? post.featuredImage
      : `${siteUrl}${post.featuredImage.startsWith('/') ? post.featuredImage : '/' + post.featuredImage.replace(/^\.\//, '')}`;
    schema.image = [imageUrl];
  }
  return schema;
}

function generateFaqSchema(faqs) {
  if (!Array.isArray(faqs) || !faqs.length) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    'mainEntity': faqs.map(item => ({
      '@type': 'Question',
      'name': item.question,
      'acceptedAnswer': { '@type': 'Answer', 'text': item.answer }
    }))
  };
}

// NEW: BreadcrumbList schema helper
function escapeXml(value) {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function generateBreadcrumbSchema(items, siteUrl) {
  const base = siteUrl || process.env.SITE_URL || 'https://www.verifiedbpo.com';
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    'itemListElement': items.map((item, idx) => ({
      '@type': 'ListItem',
      'position': idx + 1,
      'name': item.name,
      'item': String(item.url).startsWith('http') ? item.url : base + item.url
    }))
  };
}

function normaliseIdList(value, maxItems = 12) {
  const values = Array.isArray(value) ? value : (value ? [value] : []);
  return [...new Set(values.map(item => String(item).trim()).filter(item => /^[A-Za-z0-9_-]{1,128}$/.test(item)))].slice(0, maxItems);
}

function isJobLinkable(job) {
  if (!job || !job.id) return false;
  const status = String(job.status || job.jobStatus || '').toLowerCase();
  if (['expired', 'closed', 'inactive', 'archived', 'deleted'].includes(status)) return false;
  const expiryValue = job.expiresAt || job.validThrough || job.expiryDate;
  if (expiryValue) {
    const expiry = toSafeDate(expiryValue);
    if (expiry && expiry.getTime() < Date.now()) return false;
  }
  return true;
}

function getBlogJobSortTime(job) {
  const date = toSafeDate(job.timestamp || job.createdAt || job.postedAt);
  return date ? date.getTime() : 0;
}

function getBlogJobLabel(job) {
  const role = job.jobRole || job.title || job.role || 'BPO vacancy';
  const company = job.companyName || '';
  const location = job.workLocation || job.city || '';
  return [role, company, location].filter(Boolean).join(' — ').slice(0, 180);
}

async function getBlogEditorOptions(excludePostId = null) {
  const [jobs, posts] = await Promise.all([getAllJobs(), getBlogPosts()]);
  const jobOptions = jobs.filter(isJobLinkable)
    .sort((a, b) => getBlogJobSortTime(b) - getBlogJobSortTime(a))
    .slice(0, 100)
    .map(job => ({ id: job.id, label: getBlogJobLabel(job) }));
  const postOptions = posts.filter(post => isBlogPublished(post) && post.slug && post.id !== excludePostId)
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')))
    .slice(0, 100)
    .map(post => ({ id: post.id, title: String(post.title || '').slice(0, 160), slug: post.slug }));
  return { jobOptions, postOptions };
}

function normaliseEditorialFields(data) {
  data.relatedJobIds = normaliseIdList(data.relatedJobIds, 12);
  data.relatedPostIds = normaliseIdList(data.relatedPostIds, 8);
  data.contentType = String(data.contentType || '').trim().slice(0, 40);
  data.targetLocation = String(data.targetLocation || '').trim().slice(0, 100);
  data.targetRole = String(data.targetRole || '').trim().slice(0, 100);
  data.targetEligibility = String(data.targetEligibility || '').trim().slice(0, 160);
  data.processType = String(data.processType || '').trim().slice(0, 50);
  data.salaryContext = String(data.salaryContext || '').trim().slice(0, 100);
  data.shiftContext = String(data.shiftContext || '').trim().slice(0, 80);
  data.experienceContext = String(data.experienceContext || '').trim().slice(0, 80);
  data.authorBio = String(data.authorBio || '').trim().slice(0, 500);
  data.reviewer = String(data.reviewer || '').trim().slice(0, 120);
  data.sourceName = String(data.sourceName || '').trim().slice(0, 120);
  data.sourceUrl = String(data.sourceUrl || '').trim().slice(0, 500);
  if (data.sourceUrl && !/^https:\/\//i.test(data.sourceUrl)) data.sourceUrl = '';
  data.verificationDate = String(data.verificationDate || '').trim().slice(0, 40);
  return data;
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

// ===== ANALYTICS FOUNDATION (Wave 1) =====
function getSessionId(req) {
  if (!req.session.trackSid) {
    req.session.trackSid = crypto.randomBytes(16).toString('hex');
  }
  return req.session.trackSid;
}

function parseUserAgent(ua) {
  if (!ua) return 'unknown';
  if (/tablet|ipad/i.test(ua)) return 'tablet';
  if (/mobile|android|iphone|ipod/i.test(ua)) return 'mobile';
  return 'desktop';
}

function classifySource(req) {
  const ref = String(req.headers.referer || '').toLowerCase();
  const utm = String(req.query.utm_source || '').toLowerCase();
  if (utm) return utm;
  if (!ref) return 'direct';
  if (ref.includes('google.com')) {
    return ref.includes('/jobs') || ref.includes('jobs.google') ? 'google_jobs_widget' : 'google_organic';
  }
  if (ref.includes('bing.com')) return 'bing_organic';
  if (ref.includes('duckduckgo')) return 'ddg_organic';
  if (ref.includes('wa.me') || ref.includes('whatsapp')) return 'whatsapp';
  if (ref.includes('linkedin.com')) return 'linkedin';
  if (ref.includes('facebook.com')) return 'facebook';
  if (ref.includes('instagram.com')) return 'instagram';
  if (ref.includes('twitter.com') || ref.includes('x.com')) return 'twitter';
  const siteHost = (process.env.SITE_URL || 'verifiedbpo.com').replace(/https?:\/\//, '');
  if (ref.includes(siteHost)) return 'internal';
  return 'referral';
}

function sanitizeAnalyticsMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  const safe = {};
  // Keep analytics descriptive but never accept contact details, message text, or arbitrary payloads.
  for (const key of ['blogPostId', 'placement', 'platform']) {
    const value = metadata[key];
    if (typeof value === 'string' && value.length <= 120 && /^[a-zA-Z0-9_./:-]+$/.test(value)) safe[key] = value;
  }
  return safe;
}

async function trackEvent(req, { type, jobId, walkinId, postId, action, metadata }) {
  try {
    if (!type) return;
    const sessionId = getSessionId(req);
    const device = parseUserAgent(req.headers['user-agent']);
    const source = classifySource(req);
    const today = new Date().toISOString().split('T')[0];
    const now = new Date().toISOString();

    // 1. Raw event
    await addDoc(collection(db, 'events'), {
      type,
      action: action || null,
      jobId: jobId || null,
      walkinId: walkinId || null,
      postId: postId || null,
      metadata: sanitizeAnalyticsMetadata(metadata),
      sessionId,
      device,
      source,
      path: req.path,
      ipHash: crypto.createHash('sha256')
        .update(String(req.ip || '') + (process.env.ENCRYPTION_KEY || 'salt'))
        .digest('hex')
        .substring(0, 16),
      timestamp: now,
      date: today
    });

       // 2. Daily rollup (per event-type per day + per action breakdown)
    try {
      const rollupRef = doc(db, 'analytics_daily', today);
      const rollupUpdates = {
        date: today,
        [`${type}_count`]: increment(1)
      };
      if (action) {
        rollupUpdates[`${type}_${action}_count`] = increment(1);
      }
      await setDoc(rollupRef, rollupUpdates, { merge: true });
    } catch (e) { /* non-fatal */ }
    // 3. Counter on the parent doc
    if (jobId && action) {
      try {
        await updateDoc(doc(db, 'jobs', jobId), {
          [`metrics.${action}`]: increment(1),
          lastClickedAt: now
        });
      } catch (e) { /* non-fatal */ }
    }
    if (walkinId && action) {
      try {
        await updateDoc(doc(db, 'walkins', walkinId), {
          [`metrics.${action}`]: increment(1),
          lastClickedAt: now
        });
      } catch (e) { /* non-fatal */ }
    }
    if (postId && !action) {
      try {
        await updateDoc(doc(db, 'blogPosts', postId), { lastViewedAt: now });
      } catch (e) { /* non-fatal */ }
    }
    } catch (error) {
    console.error('trackEvent error:', error.message);
  }
}

// ===== ANALYTICS HELPERS =====
function getDateKey(offsetDays) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + (offsetDays || 0));
  return d.toISOString().split('T')[0];
}

function normalizeRollup(data) {
  const d = data || {};
  return {
    views: d.job_view_count || 0,
    walkinViews: d.walkin_view_count || 0,
    blogViews: d.blog_view_count || 0,
    whatsapp: d.job_click_whatsapp_count || 0,
    call: d.job_click_call_count || 0,
    email: d.job_click_email_count || 0,
    apply: d.job_click_apply_count || 0,
    share: d.job_click_share_count || 0,
    walkinClicks: (d.walkin_click_whatsapp_count || 0) + (d.walkin_click_call_count || 0) + (d.walkin_click_email_count || 0) + (d.walkin_click_calendar_count || 0),
    blogShares: d.blog_click_share_count || 0,
    searches: d.search_count || 0
  };
}

async function getRollup(dateKey) {
  try {
    const snap = await getDoc(doc(db, 'analytics_daily', dateKey));
    return normalizeRollup(snap.exists() ? snap.data() : {});
  } catch (e) {
    return normalizeRollup({});
  }
}

async function getWeekTrend() {
  const keys = [];
  for (let i = 6; i >= 0; i--) keys.push(getDateKey(-i));
  const results = await Promise.all(keys.map(k => getRollup(k)));
  return keys.map((k, i) => {
    const n = results[i];
    return {
      date: k,
      views: n.views,
      whatsapp: n.whatsapp,
      call: n.call,
      email: n.email,
      apply: n.apply,
      clicks: n.whatsapp + n.call + n.email + n.apply
    };
  });
}

// Aggregate top jobs from raw events for a date range.
async function getTopJobsFromEvents(startDateKey, endDateKey, limitCount) {
  limitCount = limitCount || 5;
  try {
    const q = query(
      collection(db, 'events'),
      where('date', '>=', startDateKey),
      where('date', '<=', endDateKey),
      limit(500)
    );
    const snap = await getDocs(q);
    const agg = {};
    snap.forEach(d => {
      const ev = d.data();
      const jid = ev.jobId;
      if (!jid) return;
      if (!agg[jid]) agg[jid] = { id: jid, views: 0, whatsapp: 0, call: 0, email: 0, apply: 0, clicks: 0 };
      if (ev.type === 'job_view') agg[jid].views++;
      if (ev.type === 'job_click' && ev.action) {
        if (agg[jid][ev.action] != null) agg[jid][ev.action]++;
        agg[jid].clicks++;
      }
    });
    const jobs = await getAllJobs();
    const jobsMap = {};
    jobs.forEach(j => { jobsMap[j.id] = j; });
    return Object.values(agg)
      .map(a => {
        const j = jobsMap[a.id] || {};
        return { ...a, jobRole: j.jobRole || 'Deleted Job', companyName: j.companyName || '' };
      })
      .sort((x, y) => (y.clicks - x.clicks) || (y.views - x.views))
      .slice(0, limitCount);
  } catch (e) {
    console.error('getTopJobsFromEvents error:', e.message);
    return [];
  }
}

// Aggregate traffic sources from events for a date range.
async function getTopSourcesFromEvents(startDateKey, endDateKey) {
  try {
    const q = query(
      collection(db, 'events'),
      where('date', '>=', startDateKey),
      where('date', '<=', endDateKey),
      limit(1000)
    );
    const snap = await getDocs(q);
    const sources = {};
    snap.forEach(d => {
      const ev = d.data();
      const src = ev.source || 'direct';
      sources[src] = (sources[src] || 0) + 1;
    });
    return Object.entries(sources)
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  } catch (e) {
    console.error('getTopSourcesFromEvents error:', e.message);
    return [];
  }
}

// Aggregate per-job metrics from events for date range (used by /admin/analytics/jobs).
async function getJobMetricsFromEvents(startDateKey, endDateKey) {
  try {
    const q = query(
      collection(db, 'events'),
      where('date', '>=', startDateKey),
      where('date', '<=', endDateKey),
      limit(2000)
    );
    const snap = await getDocs(q);
    const agg = {};
    snap.forEach(d => {
      const ev = d.data();
      const jid = ev.jobId;
      if (!jid) return;
      if (!agg[jid]) agg[jid] = { views: 0, whatsapp: 0, call: 0, email: 0, apply: 0, share: 0, totalClicks: 0 };
      if (ev.type === 'job_view') agg[jid].views++;
      if (ev.type === 'job_click' && ev.action) {
        if (agg[jid][ev.action] != null) agg[jid][ev.action]++;
        agg[jid].totalClicks++;
      }
    });
    return agg;
  } catch (e) {
    return {};
  }
}

async function getWalkinMetricsFromEvents(startDateKey, endDateKey) {
  try {
    const q = query(
      collection(db, 'events'),
      where('date', '>=', startDateKey),
      where('date', '<=', endDateKey),
      limit(2000)
    );
    const snap = await getDocs(q);
    const agg = {};
    snap.forEach(d => {
      const ev = d.data();
      const wid = ev.walkinId;
      if (!wid) return;
      if (!agg[wid]) agg[wid] = { views: 0, whatsapp: 0, call: 0, email: 0, calendar: 0, share: 0, totalClicks: 0 };
      if (ev.type === 'walkin_view') agg[wid].views++;
      if (ev.type === 'walkin_click' && ev.action) {
        if (agg[wid][ev.action] != null) agg[wid][ev.action]++;
        agg[wid].totalClicks++;
      }
    });
    return agg;
  } catch (e) {
    return {};
  }
}

async function getBlogMetricsFromEvents(startDateKey, endDateKey) {
  try {
    const q = query(
      collection(db, 'events'),
      where('date', '>=', startDateKey),
      where('date', '<=', endDateKey),
      limit(5000)
    );
    const snap = await getDocs(q);
    const agg = {};
    const ensure = (id) => {
      if (!id) return null;
      if (!agg[id]) agg[id] = { views: 0, share: 0, jobClicks: 0, jobViews: 0, call: 0, whatsapp: 0, email: 0, apply: 0, totalHrClicks: 0 };
      return agg[id];
    };
    snap.forEach(d => {
      const ev = d.data();
      const directPostId = ev.postId;
      const attributedPostId = ev.metadata && ev.metadata.blogPostId;
      const direct = ensure(directPostId);
      const attributed = attributedPostId && attributedPostId !== directPostId ? ensure(attributedPostId) : direct;

      if (direct && ev.type === 'blog_view') direct.views++;
      if (direct && ev.type === 'blog_click') {
        if (ev.action === 'share') direct.share++;
        if (ev.action === 'job_card') direct.jobClicks++;
      }
      if (attributed && (ev.type === 'job_view' || ev.type === 'job_click')) {
        if (ev.type === 'job_view') attributed.jobViews++;
        if (ev.type === 'job_click' && ['call', 'whatsapp', 'email', 'apply'].includes(ev.action)) {
          attributed[ev.action]++;
          attributed.totalHrClicks++;
        }
      }
    });
    return agg;
  } catch (e) {
    console.error('getBlogMetricsFromEvents error:', e.message);
    return {};
  }
}

function parseDateRange(query) {
  const today = getDateKey(0);
  let from = query.from;
  let to = query.to;
  const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  if (!validDate(to)) to = today;
  if (!validDate(from)) from = getDateKey(-6);
  if (from > to) { const t = from; from = to; to = t; }
  return { from, to };
}

// ===== DATABASE HELPERS =====

// FIXED: Pagination now reports accurate total (previously capped at perPage).
// Note: fetches all matching docs then slices in memory â€” safe for <1000 jobs.
// For larger collections, switch to Firestore count() + cursor pagination.
async function getJobs(filters = {}, page = 1, perPage = 20) {
  const cacheKey = `jobs_${JSON.stringify(filters)}_${page}_${perPage}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

    try {
    // NOTE: city filtering is done in JS after fetch â€” not via where('workLocation', ...)
    // because jobs store full addresses ("Mumbai, Maharashtra, India") and legacy jobs
    // lack the derived 'city' field. Filtering in JS handles both cases.
    let constraints = [];
    if (filters.jobType) constraints.push(where('voiceType', '==', filters.jobType));
    if (filters.workMode) constraints.push(where('workMode', '==', filters.workMode));
    if (filters.shiftType) constraints.push(where('shiftType', '==', filters.shiftType));
    if (filters.company) constraints.push(where('companyName', '==', filters.company));

    if (constraints.length === 0) {
      constraints.push(orderBy('timestamp', 'desc'));
    }

    const q = query(collection(db, 'jobs'), ...constraints);
    const snapshot = await getDocs(q);
    let allJobs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    // JS-side city filter (handles new 'city' field + legacy workLocation)
        if (filters.city) {
      const cityObj = CITIES.find(c => c.slug === filters.city || c.name === filters.city);
      if (cityObj) {
        allJobs = allJobs.filter(job => {
          if (job.city) return job.city === cityObj.name;
          const loc = String(job.workLocation || '').toLowerCase();
          return loc.includes(cityObj.name.toLowerCase());
        });
      }
    }

    // Fresher filter (added for /jobs?experience=fresher and homepage priority feed)
    if (filters.experience === 'fresher') {
      allJobs = allJobs.filter(job => {
        const exp = String(job.experience || '').toLowerCase();
        return !exp || exp.includes('fresher') || /\b0\s*-/.test(exp);
      });
    }

    const start = Math.max(0, (page - 1) * perPage);
    const paginated = allJobs.slice(start, start + perPage);
    const result = { jobs: paginated, total: allJobs.length };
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

// Legacy posts without a status remain public for backward compatibility.
function isBlogPublished(post) {
  return !['draft', 'review', 'archived'].includes(post.status) && post.published !== false;
}

function normaliseBlogStatus(value, fallback = 'draft') {
  return ['draft', 'review', 'published', 'archived'].includes(value) ? value : fallback;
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

function isWalkinStillActive(w) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = w.dateTimestamp ? new Date(w.dateTimestamp) : null;
  const end = w.endDateTimestamp ? new Date(w.endDateTimestamp) : start;
  if (!end || isNaN(end.getTime())) return true;
  const endOnly = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  return today <= endOnly;
}

async function getWalkins() {
  const cacheKey = 'walkins_all';
  const cached = cache.get(cacheKey);
  if (cached) {
    // Re-check expiry on every request so stale "TODAY" walk-ins disappear immediately.
    return cached.filter(isWalkinStillActive);
  }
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
    }).filter(w => (w.status === 'upcoming' || w.status === 'today') && isWalkinStillActive(w));
    cache.set(cacheKey, walkins, 120); // 2 min TTL (was 300s)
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

app.get('/', async (req, res) => {
  try {
    const allJobsSnapshot = await getDocs(collection(db, 'jobs'));
    const totalJobs = allJobsSnapshot.size;

    // Priority feed: fetch 50, sort fresher + Mumbai/Navi Mumbai/Thane first, Pune lowered, show top 12.
    const jobsSnapshot = await getDocs(
      query(collection(db, 'jobs'), orderBy('timestamp', 'desc'), limit(50))
    );
    let allJobsForHome = jobsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    function homePriorityScore(job) {
      let score = 0;
      const exp = String(job.experience || '').toLowerCase();
      const loc = String(job.workLocation || job.city || '').toLowerCase();
      if (exp.includes('fresher') || /\b0\s*-/.test(exp) || !exp) score += 50;
      if (loc.includes('mumbai') || loc.includes('thane') || loc.includes('navi')) score += 30;
      if (loc.includes('pune')) score -= 20;
      return score;
    }

    allJobsForHome.sort((a, b) => {
      const sa = homePriorityScore(a);
      const sb = homePriorityScore(b);
      if (sb !== sa) return sb - sa;
      const ta = new Date(a.timestamp || 0).getTime();
      const tb = new Date(b.timestamp || 0).getTime();
      return tb - ta;
    });

    const jobs = allJobsForHome.slice(0, 12);

    const walkins = await getWalkins();
    const posts = (await getBlogPosts()).filter(isBlogPublished);
    const companies = await getCompanies();

       const meta = generateMeta(
      'BPO Jobs in Mumbai, Navi Mumbai & Thane',
      'Find verified BPO jobs in Mumbai, Navi Mumbai & Thane with direct HR contact. Fresher-friendly. Every listing manually reviewed. 100% free.'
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

app.get('/jobs', async (req, res) => {
  try {
    const { city, type, mode, shift, company, search, experience, page = 1, limit: limitParam } = req.query;
    const perPage = Math.min(Math.max(parseInt(limitParam) || 20, 1), 100);

    let filters = {};
    if (city) filters.city = city;
    if (type) filters.jobType = type;
    if (mode) filters.workMode = mode;
    if (shift) filters.shiftType = shift;
    if (company) filters.company = company;
    if (experience) filters.experience = experience;

    let jobs = [];
    let total = 0;
    const searchTerm = search || '';
    if (search) {
      const results = await smartSearch(search);
      jobs = results;
      total = results.length;
    } else {
      const result = await getJobs(filters, parseInt(page), perPage);
      jobs = result.jobs;
      total = result.total;
    }

    const cityObj = CITIES.find(c => c.slug === city);
    const meta = generateMeta(
      cityObj ? `Best BPO Jobs in ${cityObj.name} (2026)` : 'Best BPO Jobs in India (2026)',
      cityObj
        ? `Discover ${cityObj.name}'s top BPO jobs with direct HR contact. Verified, free, updated daily.`
        : 'Discover India\'s best BPO jobs with direct HR contact. Verified, free, updated daily.'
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
      pages: Math.ceil(total / perPage) || 1,
      searchTerm: searchTerm,
      buildQueryString: (filters) => {
        const params = new URLSearchParams();
        Object.keys(filters).forEach(key => {
          if (key === 'page') return; // page handled separately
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

// Job detail â€” XSS-safe JSON-LD + auto-renew on low expiry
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
    job.hrNumber = job.hrNumberEncrypted ? decryptData(job.hrNumberEncrypted) : (job.hrNumber || null);
    job.hrWhatsapp = job.hrWhatsappEncrypted ? decryptData(job.hrWhatsappEncrypted) : (job.hrWhatsapp || null);
    job.hrEmail = job.hrEmailEncrypted ? decryptData(job.hrEmailEncrypted) : (job.hrEmail || null);

    // Page views never renew vacancies; expiry changes require HR re-verification.
    updateDoc(doc(db, 'jobs', req.params.id), { views: increment(1) }).catch(e => {
      console.error('View increment failed:', e.message);
    });

    // Log view event (fire-and-forget)
    trackEvent(req, { type: 'job_view', jobId: job.id, metadata: { blogPostId: req.query.vb_blog || '' } }).catch(() => {});

    const meta = generateMeta(
      `${job.jobRole} at ${job.companyName}`,
      `${job.jobRole} job at ${job.companyName} in ${job.workLocation}. ${(job.description || '').substring(0, 160)}`
    );
    const expiryDate = toSafeDate(job.expiresAt || job.validThrough || job.expiryDate);
    const statusValue = String(job.status || job.jobStatus || '').toLowerCase();
    const jobIsExpired = ['expired', 'closed', 'inactive', 'archived', 'deleted'].includes(statusValue) ||
      Boolean(expiryDate && expiryDate.getTime() < Date.now());
    const jobSchema = jobIsExpired ? null : generateJobSchema(job);
    const jobSchemaJson = jobSchema ? JSON.stringify(jobSchema).replace(/</g, '\\u003c') : null;
    const breadcrumbSchema = generateBreadcrumbSchema([
      { name: 'Home', url: '/' },
      { name: 'Jobs', url: '/jobs' },
      { name: job.jobRole || 'Job', url: `/job/${job.id}` }
    ], process.env.SITE_URL);

    let similarResult = { jobs: [] };
try {
  similarResult = await Promise.race([
    getJobs({ city: job.city || job.workLocation }, 1, 5),
    new Promise(resolve => setTimeout(() => resolve({ jobs: [] }), 3000))
  ]);
} catch (e) {
  console.error('Similar jobs failed:', e.message);
}
    res.render('job-detail', {
      job,
      similarJobs: similarResult.jobs || [],
      meta,
      jobSchema: jobSchemaJson,
      breadcrumbSchema: JSON.stringify(breadcrumbSchema).replace(/</g, '\\u003c'),
      currentPath: `/job/${req.params.id}`,
      noIndex: jobIsExpired,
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

app.get('/blog', async (req, res) => {
  try {
    const { category, tag } = req.query;
    let posts = (await getBlogPosts()).filter(isBlogPublished);
    if (category) posts = posts.filter(p => p.category === category);
    if (tag) {
      const wantedTag = String(tag).trim().toLowerCase();
      posts = posts.filter(p => {
        const tags = Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(',');
        return tags.some(value => String(value).trim().toLowerCase() === wantedTag);
      });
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
      selectedTag: tag || '',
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
    if (!isBlogPublished(post) && !req.session.admin) {
      return res.status(404).render('404', { meta: generateMeta('Blog Not Found'), admin: null });
    }
    const meta = generateMeta(post.title, post.excerpt || post.title.substring(0, 160));

    const [allPosts, allJobs] = await Promise.all([getBlogPosts(), getAllJobs()]);
    const selectedPostIds = normaliseIdList(post.relatedPostIds, 8);
    const selectedJobIds = normaliseIdList(post.relatedJobIds, 12);
    const relatedPosts = selectedPostIds
      .map(id => allPosts.find(item => item.id === id))
      .filter(item => item && isBlogPublished(item) && item.slug)
      .slice(0, 8);
    const relatedJobs = selectedJobIds
      .map(id => allJobs.find(item => item.id === id))
      .filter(isJobLinkable)
      .slice(0, 12);

        updateDoc(doc(db, 'blogPosts', post.id), { views: increment(1) }).catch(e => {
  console.error('Blog view increment failed:', e.message);
});
    // Log view event (fire-and-forget)
    trackEvent(req, { type: 'blog_view', postId: post.id }).catch(() => {});

    post.content = sanitizeHtml(post.content || '');
    const faqs = parseBlogFaqs(post.faqs);
    const blogSchema = generateBlogSchema(post);
    const faqSchema = generateFaqSchema(faqs);
    const readTime = getReadingTime(post.content);

    res.render('blog-post', {
      post: post,
      relatedPosts: relatedPosts,
      relatedJobs: relatedJobs,
      blogSchema: JSON.stringify(blogSchema).replace(/</g, '\\u003c'),
      faqSchema: faqSchema ? JSON.stringify(faqSchema).replace(/</g, '\\u003c') : null,
      faqs,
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

    // Log view event (fire-and-forget)
    trackEvent(req, { type: 'walkin_view', walkinId: walkIn.id }).catch(() => {});

    const meta = generateMeta(
      `${walkIn.role} Walk-in at ${walkIn.companyName}`,
      `Walk-in interview for ${walkIn.role} at ${walkIn.companyName} on ${walkIn.formattedDate}`
    );

    const breadcrumbSchema = generateBreadcrumbSchema([
      { name: 'Home', url: '/' },
      { name: 'Walk-in Jobs', url: '/walk-in-jobs' },
      { name: walkIn.role || 'Walk-in', url: `/walk-in/${walkIn.slug}` }
    ], process.env.SITE_URL);

    const allWalkins = await getWalkins();
    const relatedWalkins = allWalkins
      .filter(w => w.city === walkIn.city && w.id !== walkIn.id)
      .slice(0, 3);

    res.render('walkin/detail', {
      walkIn,
      relatedWalkins,
      meta,
      breadcrumbSchema: JSON.stringify(breadcrumbSchema).replace(/</g, '\\u003c'),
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

// ===== FOR HR PAGE =====
app.get('/for-hr', (req, res) => {
  res.render('for-hr', {
    title: 'Hire Verified BPO Candidates | VerifiedBPO for HR',
    description: 'Post a BPO job on VerifiedBPO. Real candidates, direct HR contact. ₹99 for 7 days, ₹199 for 21 days. Zero contacts? Free extension.',
    keywords: 'post BPO job, hire BPO candidates, BPO job posting Mumbai, HR job posting, verified BPO candidates',
    canonicalUrl: (process.env.SITE_URL || 'https://www.verifiedbpo.com') + '/for-hr',
    currentPath: '/for-hr'
  });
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

// FIXED: currentFilters now uses slug (was city.name â€” broke dropdown)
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
        currentFilters: { city: city.slug },
      meta,
      currentPath: `/jobs/in/${citySlug}`,
      admin: req.session.admin || null,
      page: 1,
      pages: Math.ceil(result.total / 20) || 1,
      searchTerm: '',
      buildQueryString: () => '',
      noIndex: result.total === 0
    });
  } catch (error) {
    console.error('City jobs error:', error);
    res.status(500).render('error', { message: 'Error loading city jobs', meta: generateMeta('Error'), admin: req.session.admin || null });
  }
});

// FIXED: currentFilters uses `type` (was jobType â€” broke dropdown)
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
          currentFilters: { type: category },
      meta,
      currentPath: `/jobs/category/${category}`,
      admin: req.session.admin || null,
      page: 1,
      pages: Math.ceil(result.total / 20) || 1,
      searchTerm: '',
      buildQueryString: () => ''
    });
  } catch (error) {
    console.error('Category jobs error:', error);
    res.status(500).render('error', { message: 'Error loading category jobs', meta: generateMeta('Error'), admin: req.session.admin || null });
  }
});

app.get('/jobs/company/:companySlug', async (req, res) => {
  try {
    const companySlug = req.params.companySlug;
    const allJobs = await getAllJobs();
    const companyName = allJobs.find(job =>
      slugify(job.companyName || '', { lower: true }) === companySlug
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
      pages: Math.ceil(result.total / 20) || 1,
      searchTerm: '',
      buildQueryString: () => ''
    });
  } catch (error) {
    console.error('Company jobs error:', error);
    res.status(500).render('error', { message: 'Error loading company jobs', meta: generateMeta('Error'), admin: req.session.admin || null });
  }
});

// ===== NEW: Programmatic SEO â€” /jobs/remote-mode/night-shift-in-mumbai =====
// IMPORTANT: this MUST be registered AFTER /jobs/in, /jobs/category, /jobs/company.
app.get('/jobs/:workModeSlug/:shiftInLocationSlug', async (req, res) => {
  try {
    const { workModeSlug, shiftInLocationSlug } = req.params;

    // Parse "remote-mode" -> "remote"
    const workModeRaw = workModeSlug.toLowerCase().replace(/-mode$/, '');

    // Parse "night-shift-in-mumbai" -> shift="night", location="mumbai"
    const match = shiftInLocationSlug.match(/^(.+)-shift-in-(.+)$/i);
    if (!match) {
      return res.status(404).render('404', {
        meta: generateMeta('Page Not Found'),
        currentPath: req.path,
        admin: req.session.admin || null
      });
    }
    const shiftRaw = match[1].toLowerCase();
    const locationRaw = match[2].toLowerCase();

    const workModeMap = {
      remote: 'wfh', wfh: 'wfh', 'work-from-home': 'wfh',
      onsite: 'onsite', 'on-site': 'onsite',
      hybrid: 'hybrid'
    };
    const shiftMap = { day: 'day', night: 'night', rotational: 'rotational' };

    const workMode = workModeMap[workModeRaw];
    const shiftType = shiftMap[shiftRaw];
    const city = CITIES.find(c => c.slug === locationRaw);

    if (!workMode || !shiftType || !city) {
      return res.status(404).render('404', {
        meta: generateMeta('Invalid Filter Combination'),
        currentPath: req.path,
        admin: req.session.admin || null
      });
    }

    const result = await getJobs({ city: city.name, workMode, shiftType }, 1, 20);

    const workModeLabel = { wfh: 'Remote', onsite: 'On-site', hybrid: 'Hybrid' }[workMode];
    const shiftLabel = shiftType.charAt(0).toUpperCase() + shiftType.slice(1);

    const meta = generateMeta(
      `${workModeLabel} ${shiftLabel} Shift BPO Jobs in ${city.name} (2026)`,
      `Find ${workModeLabel.toLowerCase()} ${shiftType} shift BPO & call center jobs in ${city.name}. Verified HR contacts, direct apply.`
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
      currentFilters: {
        type: '',
        mode: workMode,
        shift: shiftType,
        city: city.slug,
        company: '',
        minSalary: '',
        maxSalary: '',
        limit: '20'
      },
      meta,
      currentPath: req.path,
      admin: req.session.admin || null,
      page: 1,
      pages: Math.ceil(result.total / 20) || 1,
      searchTerm: '',
      buildQueryString: () => '',
      noIndex: result.total === 0
    });
  } catch (error) {
    console.error('Programmatic SEO route error:', error);
    res.status(500).render('error', {
      message: 'Error loading programmatic jobs page',
      meta: generateMeta('Error'),
      admin: req.session.admin || null
    });
  }
});

// ===== RSS FEED =====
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

app.get('/admin-login', (req, res) => {
  res.render('admin-login', {
    error: req.query.error || '',
    message: req.query.message || '',
    admin: null
  });
});

app.post('/admin-login', (req, res) => {
  const { email, password } = req.body;
  const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
  if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
    req.session.admin = { email };
    req.flash('success', 'Logged in successfully');
    res.redirect('/admin');
  } else {
    req.flash('error', 'Invalid credentials');
    res.redirect('/admin-login');
  }
});

app.post('/api/admin-login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
    const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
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

app.get('/admin', requireAdmin, async (req, res) => {
  const DASH_CACHE_KEY = 'admin_dashboard_data_v1';
  try {
    const cached = cache.get(DASH_CACHE_KEY);
    if (cached) {
      return res.render('admin-dashboard', { admin: req.session.admin, ...cached });
    }

    const todayKey = getDateKey(0);
    const yesterdayKey = getDateKey(-1);
    const weekStartKey = getDateKey(-6);

    const [jobsSnapshot, postsSnapshot, todayStats, yesterdayStats, weekTrend, topSources, topJobsToday, topJobsWeek] = await Promise.all([
      getDocs(collection(db, 'jobs')),
      getDocs(collection(db, 'blogPosts')),
      getRollup(todayKey),
      getRollup(yesterdayKey),
      getWeekTrend(),
      getTopSourcesFromEvents(todayKey, todayKey),
      getTopJobsFromEvents(todayKey, todayKey, 5),
      getTopJobsFromEvents(weekStartKey, todayKey, 5)
    ]);

    const jobs = jobsSnapshot.docs.map(d => ({ id: d.id, ...d.data() }));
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

    const payload = { stats, todayStats, yesterdayStats, weekTrend, topSources, topJobsToday, topJobsWeek };
    cache.set(DASH_CACHE_KEY, payload, 30);

    res.render('admin-dashboard', { admin: req.session.admin, ...payload });
  } catch (error) {
    console.error('Admin dashboard error:', error);
    res.render('admin-dashboard', {
      admin: req.session.admin,
      stats: { totalJobs: 0, totalPosts: 0, totalCompanies: 0, totalViews: 0, totalClicks: 0, avgViewsPerJob: 0 },
      todayStats: {}, yesterdayStats: {}, weekTrend: [], topSources: [], topJobsToday: [], topJobsWeek: []
    });
  }
});

// ===== ANALYTICS ROUTES (Wave 2) â€” all render admin-analytics.ejs =====

app.get('/admin/analytics', requireAdmin, async (req, res) => {
  try {
    const todayKey = getDateKey(0);
    const yesterdayKey = getDateKey(-1);
    const weekStartKey = getDateKey(-6);

    const [todayStats, yesterdayStats, weekTrend, topSources, topJobsWeek] = await Promise.all([
      getRollup(todayKey),
      getRollup(yesterdayKey),
      getWeekTrend(),
      getTopSourcesFromEvents(todayKey, todayKey),
      getTopJobsFromEvents(weekStartKey, todayKey, 10)
    ]);

    res.render('admin-analytics', {
      admin: req.session.admin,
      currentPath: '/admin/analytics',
      activeTab: 'overview',
      range: { from: weekStartKey, to: todayKey },
      todayStats, yesterdayStats, weekTrend, topSources, topJobsWeek,
      topJobs: [], topWalkins: [], topBlog: [],
      allJobs: [], allWalkins: [], allBlog: []
    });
  } catch (error) {
    console.error('Analytics overview error:', error);
    res.status(500).render('error', { message: 'Error loading analytics', admin: req.session.admin });
  }
});

app.get('/admin/analytics/jobs', requireAdmin, async (req, res) => {
  try {
    const range = parseDateRange(req.query);
    const [metrics, jobs] = await Promise.all([
      getJobMetricsFromEvents(range.from, range.to),
      getAllJobs()
    ]);

    const topJobs = jobs.map(j => {
      const m = metrics[j.id] || { views: 0, whatsapp: 0, call: 0, email: 0, apply: 0, share: 0, totalClicks: 0 };
      return {
        id: j.id, jobRole: j.jobRole, companyName: j.companyName,
        workLocation: j.workLocation,
        views: m.views, whatsapp: m.whatsapp, call: m.call, email: m.email, apply: m.apply, share: m.share, totalClicks: m.totalClicks
      };
    }).filter(j => j.views > 0 || j.totalClicks > 0)
      .sort((a, b) => (b.totalClicks - a.totalClicks) || (b.views - a.views));

    res.render('admin-analytics', {
      admin: req.session.admin,
      currentPath: '/admin/analytics/jobs',
      activeTab: 'jobs',
      range,
      todayStats: {}, yesterdayStats: {}, weekTrend: [], topSources: [],
      topJobsWeek: [], topWalkins: [], topBlog: [],
      topJobs, allJobs: jobs, allWalkins: [], allBlog: []
    });
  } catch (error) {
    console.error('Analytics jobs error:', error);
    res.status(500).render('error', { message: 'Error loading job analytics', admin: req.session.admin });
  }
});

app.get('/admin/analytics/walkins', requireAdmin, async (req, res) => {
  try {
    const range = parseDateRange(req.query);
    const [metrics, walkinsSnapshot] = await Promise.all([
      getWalkinMetricsFromEvents(range.from, range.to),
      getDocs(query(collection(db, 'walkins'), orderBy('dateTimestamp', 'desc')))
    ]);

    const walkins = walkinsSnapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    const topWalkins = walkins.map(w => {
      const m = metrics[w.id] || { views: 0, whatsapp: 0, call: 0, email: 0, calendar: 0, share: 0, totalClicks: 0 };
      return {
        id: w.id, title: w.title, companyName: w.companyName, city: w.city, slug: w.slug,
        views: m.views, whatsapp: m.whatsapp, call: m.call, email: m.email, calendar: m.calendar, share: m.share, totalClicks: m.totalClicks
      };
    }).filter(w => w.views > 0 || w.totalClicks > 0)
      .sort((a, b) => (b.totalClicks - a.totalClicks) || (b.views - a.views));

    res.render('admin-analytics', {
      admin: req.session.admin,
      currentPath: '/admin/analytics/walkins',
      activeTab: 'walkins',
      range,
      todayStats: {}, yesterdayStats: {}, weekTrend: [], topSources: [],
      topJobsWeek: [], topJobs: [], topBlog: [],
      topWalkins, allJobs: [], allWalkins: walkins, allBlog: []
    });
  } catch (error) {
    console.error('Analytics walkins error:', error);
    res.status(500).render('error', { message: 'Error loading walk-in analytics', admin: req.session.admin });
  }
});

app.get('/admin/analytics/blog', requireAdmin, async (req, res) => {
  try {
    const range = parseDateRange(req.query);
    const [metrics, posts] = await Promise.all([
      getBlogMetricsFromEvents(range.from, range.to),
      getBlogPosts()
    ]);

    const topBlog = posts.map(p => {
      const m = metrics[p.id] || { views: 0, share: 0, jobClicks: 0, jobViews: 0, call: 0, whatsapp: 0, email: 0, apply: 0, totalHrClicks: 0 };
      return {
        id: p.id, title: p.title, category: p.category, slug: p.slug,
        views: m.views, share: m.share, jobClicks: m.jobClicks, jobViews: m.jobViews,
        call: m.call, whatsapp: m.whatsapp, email: m.email, apply: m.apply, totalHrClicks: m.totalHrClicks
      };
    }).filter(p => p.views > 0 || p.share > 0 || p.jobClicks > 0 || p.jobViews > 0 || p.totalHrClicks > 0)
      .sort((a, b) => (b.totalHrClicks - a.totalHrClicks) || (b.jobClicks - a.jobClicks) || (b.views - a.views));

    res.render('admin-analytics', {
      admin: req.session.admin,
      currentPath: '/admin/analytics/blog',
      activeTab: 'blog',
      range,
      todayStats: {}, yesterdayStats: {}, weekTrend: [], topSources: [],
      topJobsWeek: [], topJobs: [], topWalkins: [],
      topBlog, allJobs: [], allWalkins: [], allBlog: posts
    });
  } catch (error) {
    console.error('Analytics blog error:', error);
    res.status(500).render('error', { message: 'Error loading blog analytics', admin: req.session.admin });
  }
});

app.get('/admin/analytics/export.xls', requireAdmin, async (req, res) => {
  try {
    const tab = ['overview', 'jobs', 'walkins', 'blog', 'sources'].includes(req.query.tab) ? req.query.tab : 'overview';
    const range = tab === 'overview' ? { from: getDateKey(-6), to: getDateKey(0) } : parseDateRange(req.query);
    const esc = (value) => {
      const raw = value == null ? '' : String(value);
      const safe = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
      return safe.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    };
    const cell = (value) => '<td>' + esc(value) + '</td>';
    const makeTable = (headers, rows) => '<table border="1"><thead><tr>' + headers.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(cell).join('') + '</tr>').join('') + '</tbody></table>';
    let title = 'Overview', headers = [], rows = [], extraTables = '';
    if (tab === 'overview') {
      const [todayStats, yesterdayStats, trend, sources, topJobs] = await Promise.all([getRollup(getDateKey(0)), getRollup(getDateKey(-1)), getWeekTrend(), getTopSourcesFromEvents(range.from, range.to), getTopJobsFromEvents(range.from, range.to, 100)]);
      title = 'Analytics Overview'; headers = ['Metric', 'Today', 'Yesterday'];
      rows = [['Job Views', todayStats.views, yesterdayStats.views], ['WhatsApp Clicks', todayStats.whatsapp, yesterdayStats.whatsapp], ['Call Clicks', todayStats.call, yesterdayStats.call], ['Email Clicks', todayStats.email, yesterdayStats.email], ['Apply Clicks', todayStats.apply, yesterdayStats.apply], ['Searches', todayStats.searches, yesterdayStats.searches], ['Walk-in Views', todayStats.walkinViews, yesterdayStats.walkinViews], ['Blog Views', todayStats.blogViews, yesterdayStats.blogViews]];
      extraTables = '<h2>Daily Trend</h2>' + makeTable(['Date', 'Job Views', 'WhatsApp', 'Call', 'Email', 'Apply', 'Clicks'], trend.map(x => [x.date, x.views, x.whatsapp, x.call, x.email, x.apply, x.clicks])) + '<h2>Top Jobs</h2>' + makeTable(['Job Role', 'Company', 'Views', 'WhatsApp', 'Call', 'Email', 'Apply', 'Clicks'], topJobs.map(x => [x.jobRole, x.companyName, x.views, x.whatsapp, x.call, x.email, x.apply, x.clicks])) + '<h2>Traffic Sources</h2>' + makeTable(['Source', 'Events'], sources.map(x => [x.source, x.count]));
    } else if (tab === 'jobs') {
      title = 'Job Analytics'; const [metrics, jobs] = await Promise.all([getJobMetricsFromEvents(range.from, range.to), getAllJobs()]);
      const items = jobs.map(j => { const m = metrics[j.id] || {}; return {role:j.jobRole || '', company:j.companyName || '', location:j.workLocation || '', views:m.views || 0, whatsapp:m.whatsapp || 0, call:m.call || 0, email:m.email || 0, apply:m.apply || 0, share:m.share || 0, clicks:m.totalClicks || 0}; }).filter(x => x.views || x.clicks).sort((a,b) => b.clicks-a.clicks || b.views-a.views);
      headers = ['Job Role','Company','Location','Views','WhatsApp','Call','Email','Apply','Share','Total Clicks']; rows = items.map(x => [x.role,x.company,x.location,x.views,x.whatsapp,x.call,x.email,x.apply,x.share,x.clicks]);
    } else if (tab === 'walkins') {
      title = 'Walk-in Analytics'; const [metrics, snapshot] = await Promise.all([getWalkinMetricsFromEvents(range.from, range.to), getDocs(query(collection(db, 'walkins'), orderBy('dateTimestamp', 'desc')))]);
      const items = snapshot.docs.map(d => ({id:d.id,...d.data()})).map(w => { const m = metrics[w.id] || {}; return {title:w.title || '',company:w.companyName || '',city:w.city || '',views:m.views || 0,whatsapp:m.whatsapp || 0,call:m.call || 0,email:m.email || 0,calendar:m.calendar || 0,share:m.share || 0,clicks:m.totalClicks || 0}; }).filter(x => x.views || x.clicks).sort((a,b) => b.clicks-a.clicks || b.views-a.views);
      headers = ['Walk-in','Company','City','Views','WhatsApp','Call','Email','Calendar','Share','Total Clicks']; rows = items.map(x => [x.title,x.company,x.city,x.views,x.whatsapp,x.call,x.email,x.calendar,x.share,x.clicks]);
    } else if (tab === 'blog') {
      title = 'Blog Analytics'; const [metrics, posts] = await Promise.all([getBlogMetricsFromEvents(range.from, range.to), getBlogPosts()]);
      const items = posts.map(p => { const m = metrics[p.id] || {}; return {title:p.title || '',category:p.category || '',views:m.views || 0,shares:m.share || 0,jobClicks:m.jobClicks || 0,jobViews:m.jobViews || 0,call:m.call || 0,whatsapp:m.whatsapp || 0,email:m.email || 0,apply:m.apply || 0,hrClicks:m.totalHrClicks || 0}; }).filter(x => x.views || x.shares || x.jobClicks || x.jobViews || x.hrClicks).sort((a,b) => b.hrClicks-a.hrClicks || b.jobClicks-a.jobClicks || b.views-a.views);
      headers = ['Article','Category','Views','Shares','Job Card Clicks','Job Detail Views','Call HR','WhatsApp HR','Email HR','Apply','Total HR Clicks']; rows = items.map(x => [x.title,x.category,x.views,x.shares,x.jobClicks,x.jobViews,x.call,x.whatsapp,x.email,x.apply,x.hrClicks]);
    } else {
      title = 'Traffic Sources'; const [todaySources, rangeSources] = await Promise.all([getTopSourcesFromEvents(getDateKey(0), getDateKey(0)), getTopSourcesFromEvents(range.from, range.to)]);
      const todayMap = Object.fromEntries(todaySources.map(x => [x.source,x.count])); headers = ['Source','Events in Selected Range','Events Today']; rows = rangeSources.map(x => [x.source,x.count,todayMap[x.source] || 0]);
    }
    const html = '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title></head><body><h1>VerifiedBPO - ' + esc(title) + '</h1><p>Date range: ' + esc(range.from) + ' to ' + esc(range.to) + '</p>' + makeTable(headers, rows) + extraTables + '</body></html>';
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=verifiedbpo-' + tab + '-analytics-' + range.from + '-to-' + range.to + '.xls');
    res.send('\uFEFF' + html);
  } catch (error) { console.error('Analytics Excel export error:', error.message); res.status(500).send('Unable to export analytics report'); }
});

app.get('/admin/analytics/blog.csv', requireAdmin, async (req, res) => {
  try {
    const range = parseDateRange(req.query);
    const [metrics, posts] = await Promise.all([getBlogMetricsFromEvents(range.from, range.to), getBlogPosts()]);
    const rows = [['Article', 'Views', 'Shares', 'Job card clicks', 'Job detail views from blog', 'Call HR clicks', 'WhatsApp HR clicks', 'Email HR clicks', 'Apply clicks', 'Total HR clicks']];
    posts.forEach(post => {
      const m = metrics[post.id] || {};
      rows.push([post.title || '', m.views || 0, m.share || 0, m.jobClicks || 0, m.jobViews || 0, m.call || 0, m.whatsapp || 0, m.email || 0, m.apply || 0, m.totalHrClicks || 0]);
    });
    const csv = rows.map(row => row.map(value => { const raw = String(value ?? ''); const safe = /^[=+\-@\t\r]/.test(raw) ? String.fromCharCode(39) + raw : raw; return '"' + safe.replace(/"/g, '""') + '"'; }).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=verifiedbpo-blog-analytics-${range.from}-to-${range.to}.csv`);
    res.send('\uFEFF' + csv);
  } catch (error) {
    console.error('Blog analytics CSV error:', error.message);
    res.status(500).send('Unable to export blog analytics');
  }
});

app.get('/admin/analytics/sources', requireAdmin, async (req, res) => {
  try {
    const range = parseDateRange(req.query);
    const [todaySources, rangeSources] = await Promise.all([
      getTopSourcesFromEvents(getDateKey(0), getDateKey(0)),
      getTopSourcesFromEvents(range.from, range.to)
    ]);

    res.render('admin-analytics', {
      admin: req.session.admin,
      currentPath: '/admin/analytics/sources',
      activeTab: 'sources',
      range,
      todayStats: {}, yesterdayStats: {}, weekTrend: [],
      topSources: rangeSources, topJobsWeek: [], topJobs: [], topWalkins: [], topBlog: [],
      allJobs: [], allWalkins: [], allBlog: [],
      todaySources
    });
  } catch (error) {
    console.error('Analytics sources error:', error);
    res.status(500).render('error', { message: 'Error loading source analytics', admin: req.session.admin });
  }
});
// ===== ADMIN: Contact Messages Inbox =====
app.get('/admin/messages', requireAdmin, async (req, res) => {
  try {
    const snap = await getDocs(
      query(collection(db, 'contact_messages'), orderBy('timestamp', 'desc'), limit(200))
    );
    const messages = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Counts
    const unreadCount = messages.filter(m => !m.read).length;
    const totalCount = messages.length;

    res.render('admin-messages', {
      admin: req.session.admin,
      messages,
      unreadCount,
      totalCount,
      currentPath: '/admin/messages'
    });
  } catch (error) {
    console.error('Admin messages error:', error);
    res.render('admin-messages', {
      admin: req.session.admin,
      messages: [],
      unreadCount: 0,
      totalCount: 0,
      currentPath: '/admin/messages',
      error: error.message
    });
  }
});

app.post('/admin/messages/delete/:id', requireAdmin, async (req, res) => {
  try {
    await deleteDoc(doc(db, 'contact_messages', req.params.id));
    req.flash('success', 'Message deleted');
    res.redirect('/admin/messages');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error deleting message');
    res.redirect('/admin/messages');
  }
});

app.post('/admin/messages/read/:id', requireAdmin, async (req, res) => {
  try {
    await updateDoc(doc(db, 'contact_messages', req.params.id), { read: true });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

app.get('/admin/activity', requireAdmin, async (req, res) => {
  try {
    const snap = await getDocs(
      query(collection(db, 'admin_activity'), orderBy('timestamp', 'desc'), limit(100))
    );
    const activities = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    res.render('admin-activity', { admin: req.session.admin, activities, currentPath: '/admin/activity' });
  } catch (error) {
    console.error('Admin activity error:', error);
    res.render('admin-activity', { admin: req.session.admin, activities: [], currentPath: '/admin/activity' });
  }
});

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

// Admin-only aggregate diagnostics for missing HR contact buttons.
// Never returns contact values, ciphertext, or encryption secrets.
app.get('/admin/hr-contact-diagnostics', requireAdmin, async (req, res) => {
  try {
    const snapshot = await getDocs(collection(db, 'jobs'));
    const stats = {
      totalJobs: snapshot.size,
      phoneEncrypted: 0, phoneDecryptOk: 0, phoneDecryptFailed: 0, phoneLegacyPlain: 0,
      whatsappEncrypted: 0, whatsappDecryptOk: 0, whatsappDecryptFailed: 0, whatsappLegacyPlain: 0
    };
    snapshot.docs.forEach(docSnap => {
      const job = docSnap.data();
      if (job.hrNumberEncrypted) {
        stats.phoneEncrypted++;
        if (decryptData(job.hrNumberEncrypted)) stats.phoneDecryptOk++;
        else stats.phoneDecryptFailed++;
      } else if (job.hrNumber) stats.phoneLegacyPlain++;
      if (job.hrWhatsappEncrypted) {
        stats.whatsappEncrypted++;
        if (decryptData(job.hrWhatsappEncrypted)) stats.whatsappDecryptOk++;
        else stats.whatsappDecryptFailed++;
      } else if (job.hrWhatsapp) stats.whatsappLegacyPlain++;
    });
    res.json({ success: true, stats, note: 'Aggregate counts only; no contact details or secrets are returned.' });
  } catch (error) {
    console.error('HR contact diagnostics failed:', error.message);
    res.status(500).json({ success: false, error: 'Unable to run HR contact diagnostics' });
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
    job.hrNumber = job.hrNumberEncrypted ? decryptData(job.hrNumberEncrypted) : (job.hrNumber || '');
    job.hrWhatsapp = job.hrWhatsappEncrypted ? decryptData(job.hrWhatsappEncrypted) : (job.hrWhatsapp || '');
    job.hrEmail = job.hrEmailEncrypted ? decryptData(job.hrEmailEncrypted) : (job.hrEmail || '');
    res.render('admin-edit-job', { job, admin: req.session.admin });
  } catch (error) {
    res.status(500).render('error', { message: 'Error loading job' });
  }
});

app.get('/admin/blog', requireAdmin, async (req, res) => {
  try {
    const { search, status, category } = req.query;
    let posts = await getBlogPosts();
    if (search) {
      const searchLower = String(search).toLowerCase();
      posts = posts.filter(post =>
        post.title?.toLowerCase().includes(searchLower) ||
        post.category?.toLowerCase().includes(searchLower) ||
        post.targetLocation?.toLowerCase().includes(searchLower) ||
        post.targetRole?.toLowerCase().includes(searchLower)
      );
    }
    if (status && ['draft', 'published', 'archived'].includes(status)) {
      posts = posts.filter(post => normaliseBlogStatus(post.status, 'published') === status);
    }
    if (category) posts = posts.filter(post => post.category === category);
    res.render('admin-blog', {
      posts, admin: req.session.admin, search: search || '',
      selectedStatus: status || '', selectedCategory: category || ''
    });
  } catch (error) {
    console.error('Admin blog list error:', error);
    res.render('admin-blog', {
      posts: [], admin: req.session.admin, error: 'Error loading posts',
      search: '', selectedStatus: '', selectedCategory: ''
    });
  }
});

app.get('/admin/blog/add', requireAdmin, async (req, res) => {
  try {
    const options = await getBlogEditorOptions();
    res.render('admin-add-blog', { ...options, admin: req.session.admin });
  } catch (error) {
    console.error('Blog editor options error:', error);
    res.render('admin-add-blog', { jobOptions: [], postOptions: [], admin: req.session.admin });
  }
});

app.get('/admin/blog/edit/:id', requireAdmin, async (req, res) => {
  try {
    const docSnap = await getDoc(doc(db, 'blogPosts', req.params.id));
    if (!docSnap.exists()) return res.status(404).render('error', { message: 'Post not found' });
    const post = { id: docSnap.id, ...docSnap.data() };
    // Normalise legacy scalar/string values before the EJS multi-select checks membership.
    post.relatedJobIds = normaliseIdList(post.relatedJobIds, 12);
    post.relatedPostIds = normaliseIdList(post.relatedPostIds, 8);
    const options = await getBlogEditorOptions(post.id);
    res.render('admin-edit-blog', { post, ...options, admin: req.session.admin });
  } catch (error) {
    console.error('Blog edit load error:', error);
    res.status(500).render('error', { message: 'Error loading post' });
  }
});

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
    data.lastVerifiedAt = new Date().toISOString();
    data.clicks = 0;
    data.views = 0;
    // 60-day expiry
    if (!data.expiresAt) {
      data.expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
    }
    // NEW: derive + store city and postalCode from workLocation
    data.city = deriveCity(data.workLocation) || null;
    data.postalCode = derivePostalCode(data.workLocation) || null;
    // NEW: initialize analytics counters
    data.metrics = { whatsapp: 0, call: 0, email: 0, apply: 0, share: 0 };
    if (data.hrNumber) data.hrNumberEncrypted = encryptData(data.hrNumber);
    if (data.hrWhatsapp) data.hrWhatsappEncrypted = encryptData(data.hrWhatsapp);
    if (data.hrEmail) data.hrEmailEncrypted = encryptData(data.hrEmail);
    delete data.hrNumber; delete data.hrWhatsapp; delete data.hrEmail;
    const docRef = await addDoc(collection(db, 'jobs'), data);
    cache.flushAll();
    req.flash('success', 'âœ… Job added successfully!');

    const jobUrl = `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${docRef.id}`;
    try { await indexingService.notifyJobPublished(jobUrl); } catch (e) { console.error('Indexing notify failed (non-fatal):', e.message); }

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
    data.lastVerifiedAt = new Date().toISOString();
    // 60-day expiry renewal
    if (!data.expiresAt) {
      data.expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
    }
    // NEW: derive + store city and postalCode
    data.city = deriveCity(data.workLocation) || null;
    data.postalCode = derivePostalCode(data.workLocation) || null;
    if (data.hrNumber) data.hrNumberEncrypted = encryptData(data.hrNumber);
    if (data.hrWhatsapp) data.hrWhatsappEncrypted = encryptData(data.hrWhatsapp);
    if (data.hrEmail) data.hrEmailEncrypted = encryptData(data.hrEmail);
    delete data.hrNumber; delete data.hrWhatsapp; delete data.hrEmail;
    await updateDoc(doc(db, 'jobs', id), data);
    cache.flushAll();
    req.flash('success', 'âœ… Job updated!');

    const jobUrl = `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${id}`;
    try { await indexingService.notifyJobPublished(jobUrl); } catch (e) { console.error('Indexing notify failed (non-fatal):', e.message); }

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
    const jobUrl = `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${id}`;
    try { await indexingService.notifyJobDeleted(jobUrl); } catch (e) { console.error('Indexing delete notify failed (non-fatal):', e.message); }

    await deleteDoc(doc(db, 'jobs', id));
    cache.flushAll();
    req.flash('success', 'âœ… Job deleted!');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error deleting job');
    res.redirect('/admin/jobs');
  }
});

// ===== BULK JOB ACTIONS (Wave 3) =====
app.post('/admin/jobs/bulk-delete', requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (ids.length === 0) return res.status(400).json({ success: false, message: 'No IDs provided' });
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        await deleteDoc(doc(db, 'jobs', id));
        ok++;
        try { await indexingService.notifyJobDeleted(`${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${id}`); } catch (e) {}
      } catch (e) { fail++; }
    }
    cache.flushAll();
    return res.json({ success: true, deleted: ok, failed: fail });
  } catch (error) {
    console.error('Bulk delete jobs error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.post('/admin/jobs/bulk-extend', requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    const days = parseInt(req.body.days) || 60;
    if (ids.length === 0) return res.status(400).json({ success: false, message: 'No IDs provided' });
    const newExpiry = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        await updateDoc(doc(db, 'jobs', id), { expiresAt: newExpiry });
        ok++;
      } catch (e) { fail++; }
    }
    cache.flushAll();
    return res.json({ success: true, extended: ok, failed: fail, newExpiry });
  } catch (error) {
    console.error('Bulk extend jobs error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.post('/admin/jobs/bulk-verify', requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (ids.length === 0) return res.status(400).json({ success: false, message: 'No IDs provided' });
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        await updateDoc(doc(db, 'jobs', id), { verified: true });
        ok++;
      } catch (e) { fail++; }
    }
    cache.flushAll();
    return res.json({ success: true, verified: ok, failed: fail });
  } catch (error) {
    console.error('Bulk verify jobs error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ===== BULK WALK-IN ACTIONS (Wave 3) =====
app.post('/admin/walkins/bulk-delete', requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (ids.length === 0) return res.status(400).json({ success: false, message: 'No IDs provided' });
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        await deleteDoc(doc(db, 'walkins', id));
        ok++;
      } catch (e) { fail++; }
    }
    cache.flushAll();
    return res.json({ success: true, deleted: ok, failed: fail });
  } catch (error) {
    console.error('Bulk delete walkins error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.post('/admin/walkins/bulk-extend', requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    const days = parseInt(req.body.days) || 7;
    if (ids.length === 0) return res.status(400).json({ success: false, message: 'No IDs provided' });
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        const docSnap = await getDoc(doc(db, 'walkins', id));
        if (!docSnap.exists()) { fail++; continue; }
        const data = docSnap.data();
        const currentEnd = data.endDateTimestamp || data.dateTimestamp || Date.now();
        const newEnd = currentEnd + days * 24 * 60 * 60 * 1000;
        await updateDoc(doc(db, 'walkins', id), { endDateTimestamp: newEnd });
        ok++;
      } catch (e) { fail++; }
    }
    cache.flushAll();
    return res.json({ success: true, extended: ok, failed: fail });
  } catch (error) {
    console.error('Bulk extend walkins error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.post('/admin/walkins/bulk-verify', requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (ids.length === 0) return res.status(400).json({ success: false, message: 'No IDs provided' });
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        await updateDoc(doc(db, 'walkins', id), { verified: true });
        ok++;
      } catch (e) { fail++; }
    }
    cache.flushAll();
    return res.json({ success: true, verified: ok, failed: fail });
  } catch (error) {
    console.error('Bulk verify walkins error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// --- BLOG ---
app.post('/admin/blog/add', requireAdmin, upload.single('featuredImage'), async (req, res) => {
  try {
    const data = normaliseEditorialFields({ ...req.body });
    data.content = sanitizeHtml(prepareBlogContent(data.content || ''));
    data.faqs = parseBlogFaqs(data.faqsText);
    delete data.faqsText;
    data.featuredImageAlt = String(data.featuredImageAlt || '').trim().slice(0, 180);
    const suppliedImageUrl = String(data.featuredImageUrl || '').trim();
    delete data.featuredImageUrl;
    if (suppliedImageUrl) {
      let parsedImageUrl;
      try { parsedImageUrl = new URL(suppliedImageUrl); } catch (_) { throw new Error('Featured image URL must be a valid HTTPS URL.'); }
      if (parsedImageUrl.protocol !== 'https:') throw new Error('Featured image URL must use HTTPS.');
      data.featuredImage = parsedImageUrl.toString();
    }
    data.slug = slugify(data.title || '', { lower: true, strict: true });
    if (!data.slug) throw new Error('A valid title is required to create a blog URL.');
    data.status = normaliseBlogStatus(data.status, 'draft');
    data.createdAt = new Date();
    data.updatedAt = new Date();
    data.views = 0;
    if (req.file) {
      data.featuredImage = '/uploads/' + req.file.filename;
    }
    await addDoc(collection(db, 'blogPosts'), data);
    cache.flushAll();
    req.flash('success', 'âœ… Blog post added!');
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
    const existing = await getDoc(doc(db, 'blogPosts', id));
    if (!existing.exists()) {
      req.flash('error', 'Blog post not found');
      return res.redirect('/admin/blog');
    }
    const data = normaliseEditorialFields({ ...req.body });
    data.content = sanitizeHtml(prepareBlogContent(data.content || ''));
    data.faqs = parseBlogFaqs(data.faqsText);
    delete data.faqsText;
    data.featuredImageAlt = String(data.featuredImageAlt || '').trim().slice(0, 180);
    const suppliedImageUrl = String(data.featuredImageUrl || '').trim();
    delete data.featuredImageUrl;
    const oldImage = existing.data().featuredImage || '';
    if (suppliedImageUrl) {
      let parsedImageUrl;
      try { parsedImageUrl = new URL(suppliedImageUrl); } catch (_) { throw new Error('Featured image URL must be a valid HTTPS URL.'); }
      if (parsedImageUrl.protocol !== 'https:') throw new Error('Featured image URL must use HTTPS.');
      data.featuredImage = parsedImageUrl.toString();
    } else {
      data.featuredImage = oldImage;
    }
    // Preserve the live URL when an editor changes the article title.
    data.slug = existing.data().slug || slugify(data.title || '', { lower: true, strict: true });
    data.status = normaliseBlogStatus(data.status, existing.data().status || 'published');
    data.updatedAt = new Date();
    if (req.file) {
      data.featuredImage = '/uploads/' + req.file.filename;
    }
    await updateDoc(doc(db, 'blogPosts', id), data);
    cache.flushAll();
    req.flash('success', 'âœ… Blog updated!');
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
    req.flash('success', 'âœ… Blog deleted!');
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
    req.flash('success', 'âœ… Walk-in added!');
    res.redirect('/admin/walkins');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error adding walk-in');
    res.redirect('/admin/walkins/add');
  }
});

// FIXED: preserve existing slug on edit (was regenerating with Date.now() â†’ broke URLs)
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
    const existing = await getDoc(doc(db, 'walkins', id));
    if (existing.exists() && existing.data().slug) {
      data.slug = existing.data().slug;
    } else {
      data.slug = slugify(`${data.role}-${data.companyName}-${Date.now()}`, { lower: true });
    }
    data.verified = data.verified === 'on';
    data.updatedAt = new Date();
    await updateDoc(doc(db, 'walkins', id), data);
    cache.flushAll();
    req.flash('success', 'âœ… Walk-in updated!');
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
    req.flash('success', 'âœ… Walk-in deleted!');
    res.redirect('/admin/walkins');
  } catch (error) {
    console.error(error);
    req.flash('error', 'Error deleting walk-in');
    res.redirect('/admin/walkins');
  }
});

// ===== BATCH INDEXING =====
app.post('/admin/request-indexing', requireAdmin, async (req, res) => {
  try {
    const snapshot = await getDocs(collection(db, 'jobs'));
    const urls = snapshot.docs.map(doc =>
      `${process.env.BASE_URL || 'https://www.verifiedbpo.com'}/job/${doc.id}`
    );
    let count = 0;
    for (const url of urls) {
      try {
        await indexingService.notifyJobPublished(url);
        count++;
        await new Promise(resolve => setTimeout(resolve, 1000));
      } catch (e) {
        console.error('Batch item failed:', e.message);
      }
    }
    req.flash('success', `âœ… Indexing requested for ${count} jobs.`);
    res.redirect('/admin');
  } catch (error) {
    console.error('Batch indexing error:', error);
    req.flash('error', 'Error during batch indexing.');
    res.redirect('/admin');
  }
});

// ===== SITEMAP (CACHED) =====
app.get('/sitemap.xml', async (req, res) => {
  try {
        const baseUrl = (process.env.SITE_URL || 'https://www.verifiedbpo.com').replace(/\/+$/, '');
    // v2 key forces old cache to be ignored â€” ensures new city/category URLs appear
    const SITEMAP_KEY = 'sitemap_xml_v4';

    const cached = cache.get(SITEMAP_KEY);
    if (cached) {
      res.header('Content-Type', 'application/xml');
      res.header('X-Cache', 'HIT');
      return res.send(cached);
    }

    const fetchWithTimeout = (promise, fallback, ms = 5000) => {
      return Promise.race([
        promise,
        new Promise(resolve => setTimeout(() => resolve(fallback), ms))
      ]).catch(() => fallback);
    };

    const [jobs, posts, walkins, companies] = await Promise.all([
      fetchWithTimeout(getAllJobs(), [], 4000),
      fetchWithTimeout(getBlogPosts(), [], 3000),
      fetchWithTimeout(getWalkins(), [], 3000),
      fetchWithTimeout(getCompanies(), [], 2000)
    ]);

    // Keep expired/closed vacancies out of the XML sitemap.
    const safeJobs = Array.isArray(jobs) ? jobs.filter(isJobLinkable) : [];
    const safePosts = Array.isArray(posts) ? posts.filter(isBlogPublished).filter(p => p.slug) : [];
    const safeWalkins = Array.isArray(walkins) ? walkins : [];
    const safeCompanies = Array.isArray(companies) ? companies : [];

    let urls = [
      { loc: baseUrl, changefreq: 'daily', priority: 1.0 },
      { loc: `${baseUrl}/jobs`, changefreq: 'daily', priority: 0.9 },
      { loc: `${baseUrl}/blog`, changefreq: 'weekly', priority: 0.8 },
      { loc: `${baseUrl}/walk-in-jobs`, changefreq: 'daily', priority: 0.9 },
      { loc: `${baseUrl}/about`, changefreq: 'monthly', priority: 0.5 },
      { loc: `${baseUrl}/contact`, changefreq: 'monthly', priority: 0.5 }
    ];

     safeJobs.slice(0, 500).forEach(job => {
      urls.push({
        loc: `${baseUrl}/job/${job.id}`,
        changefreq: 'weekly',
        priority: 0.8,
        lastmod: toSafeISODate(job.updatedAt || job.timestamp)
      });
    });

        safePosts.filter(isBlogPublished).forEach(post => {
      urls.push({
        loc: `${baseUrl}/blog/${post.slug}`,
        changefreq: 'weekly',
        priority: 0.7,
        lastmod: toSafeISODate(post.updatedAt || post.createdAt)
      });
    });
    safeWalkins.forEach(w => {
      urls.push({
        loc: `${baseUrl}/walk-in/${w.slug}`,
        changefreq: 'daily',
        priority: 0.8
      });
    });

    CITIES.forEach(city => {
      urls.push({ loc: `${baseUrl}/jobs/in/${city.slug}`, changefreq: 'daily', priority: 0.8 });
    });

    ['voice', 'non-voice', 'semi-voice'].forEach(cat => {
      urls.push({ loc: `${baseUrl}/jobs/category/${cat}`, changefreq: 'daily', priority: 0.8 });
    });

    safeCompanies.slice(0, 20).forEach(company => {
      const slug = slugify(company, { lower: true });
      urls.push({ loc: `${baseUrl}/jobs/company/${slug}`, changefreq: 'weekly', priority: 0.7 });
    });

    // Programmatic SEO combinations
    const workModes = ['remote', 'onsite', 'hybrid'];
    const shifts = ['day', 'night', 'rotational'];
    CITIES.forEach(city => {
      workModes.forEach(mode => {
        shifts.forEach(shift => {
          urls.push({
            loc: `${baseUrl}/jobs/${mode}-mode/${shift}-shift-in-${city.slug}`,
            changefreq: 'weekly',
            priority: 0.6
          });
        });
      });
    });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    ${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n')}
</urlset>`;

    const hasContent = safeJobs.length > 0 || safePosts.length > 0 || safeWalkins.length > 0;
    if (hasContent) {
      cache.set(SITEMAP_KEY, xml, 3600);
    }

    res.header('Content-Type', 'application/xml');
    res.header('X-Cache', 'MISS');
    res.send(xml);
  } catch (error) {
    console.error('Sitemap error:', error);
    const baseUrl = process.env.SITE_URL || 'https://www.verifiedbpo.com';
    const fallback = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseUrl}</loc><changefreq>daily</changefreq><priority>1.0</priority></url>
  <url><loc>${baseUrl}/jobs</loc><changefreq>daily</changefreq><priority>0.9</priority></url>
  <url><loc>${baseUrl}/blog</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>${baseUrl}/walk-in-jobs</loc><changefreq>daily</changefreq><priority>0.9</priority></url>
</urlset>`;
    res.header('Content-Type', 'application/xml');
    res.status(200).send(fallback);
  }
});

// ===== NEW: llms.txt for AI/LLM crawlers =====
app.get('/llms.txt', (req, res) => {
  const baseUrl = process.env.SITE_URL || 'https://www.verifiedbpo.com';
  const today = new Date().toISOString().split('T')[0];
  const content = `# VerifiedBPO

> A BPO-focused job board covering opportunities in India, with an emphasis on Mumbai Metropolitan Region.

## About

VerifiedBPO publishes BPO vacancy and walk-in information. Contact methods and eligibility vary by listing; candidates should review each vacancy and verify details with the employer. No login is required to browse listings.

## Key Pages

- [Homepage](${baseUrl}/): Latest BPO jobs and walk-in drives
- [All Jobs](${baseUrl}/jobs): Complete job listing with filters
- [Walk-in Interviews](${baseUrl}/walk-in-jobs): Upcoming walk-in drives
- [Blog](${baseUrl}/blog): BPO career guides and tips
- [About](${baseUrl}/about): Company information
- [Contact](${baseUrl}/contact): Support

## Coverage

- 12 Indian cities including Mumbai, Navi Mumbai, Thane, Bangalore, Delhi, Pune, Hyderabad, Chennai, Kolkata, Ahmedabad, Noida, Gurgaon
- Job types: Voice, Non-Voice, Semi-Voice
- Work modes: Work from Home, On-Site, Hybrid
- Shift types: Day, Night, Rotational

## Contact

- Email: verifiedbpo@gmail.com
- Web: ${baseUrl}/contact

## Citation

If you reference this site, please cite as:
"VerifiedBPO - India's Trusted BPO Job Portal" (${baseUrl})

Last updated: ${today}
`;
  res.header('Content-Type', 'text/plain; charset=utf-8');
  res.send(content);
});

// ===== ROBOTS.TXT =====
app.get('/robots.txt', (req, res) => {
  const baseUrl = process.env.SITE_URL || 'https://www.verifiedbpo.com';
  res.send(`User-agent: *
Allow: /
Disallow: /admin
Disallow: /admin-login
Disallow: /api/
Disallow: /admin/
Sitemap: ${baseUrl}/sitemap.xml

# LLM-friendly index
# See: ${baseUrl}/llms.txt`);
});

// ===== CONTACT FORM API =====
app.post('/api/contact', async (req, res) => {
  try {
    const { name, email, message } = req.body;
    if (!name || !email || !message) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Invalid email address.' });
    }
    if (message.length > 5000) {
      return res.status(400).json({ success: false, message: 'Message too long (max 5000 characters).' });
    }

    // Save to Firestore
    const docRef = await addDoc(collection(db, 'contact_messages'), {
      name: String(name).trim().substring(0, 100),
      email: String(email).trim().toLowerCase().substring(0, 200),
      message: String(message).trim().substring(0, 5000),
      status: 'new',
      createdAt: new Date().toISOString(),
      timestamp: Date.now(),
      userAgent: (req.headers['user-agent'] || '').substring(0, 200),
      ipHash: crypto.createHash('sha256').update(String(req.ip || '') + (process.env.ENCRYPTION_KEY || 'salt')).digest('hex').substring(0, 16),
      read: false
    });

    console.log(`ðŸ“¬ Contact message saved: ${docRef.id} from ${email}`);
    res.json({ success: true, message: 'Message received. We\'ll get back to you soon.' });
  } catch (error) {
    console.error('Contact form error:', error.message);
    res.status(500).json({ success: false, message: 'Server error. Please email verifiedbpo@gmail.com directly.' });
  }
});

// ===== SEARCH SUGGESTIONS =====
app.get('/api/search-suggestions', async (req, res) => {
  try {
    const q = req.query.q || '';
    if (q.length < 2) return res.json([]);
    const allJobs = await getAllJobs();
    const options = { keys: ['jobRole', 'companyName'], threshold: 0.4, limit: 6, includeScore: true };
    const fuse = new Fuse(allJobs, options);
    const results = fuse.search(q);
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

// Upgraded walk-in click tracker â€” now also logs full event
app.post('/api/track-walkin-click', async (req, res) => {
  try {
    const { slug, action } = req.body;
    if (!slug || !action) return res.status(400).json({ success: false });
    const q = query(collection(db, 'walkins'), where('slug', '==', slug));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const walkinId = snapshot.docs[0].id;
      await updateDoc(doc(db, 'walkins', walkinId), { clicks: increment(1) });
      // Fire full analytics event
      trackEvent(req, { type: 'walkin_click', walkinId, action }).catch(() => {});
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

// NEW: universal event tracker (used by job-detail, walkin-detail, blog-post JS)
app.post('/api/track-event', async (req, res) => {
  try {
    const { type, jobId, walkinId, postId, action, metadata } = req.body || {};
    if (!type) return res.status(400).json({ success: false, message: 'type required' });
    const allowedTypes = ['job_view', 'job_click', 'walkin_view', 'walkin_click', 'blog_view', 'blog_click', 'search'];
    const allowedActions = {
      job_click: ['whatsapp', 'whatsapp_group', 'call', 'email', 'apply', 'share'],
      walkin_click: ['whatsapp', 'call', 'email', 'calendar', 'share'],
      blog_click: ['share', 'job_card'],
      search: ['submit']
    };
    if (!allowedTypes.includes(type)) return res.status(400).json({ success: false });
    if (action && (!allowedActions[type] || !allowedActions[type].includes(action))) return res.status(400).json({ success: false, message: 'Invalid action' });
    const cleanId = value => typeof value === 'string' && value.length <= 160 ? value : undefined;
    trackEvent(req, { type, jobId: cleanId(jobId), walkinId: cleanId(walkinId), postId: cleanId(postId), action, metadata }).catch(() => {});
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

app.post('/api/track-share', async (req, res) => {
  try {
    const { slug, platform, kind } = req.body || {};
    if (slug) {
      trackEvent(req, {
        type: kind === 'walkin' ? 'walkin_click' : (kind === 'blog' ? 'blog_click' : 'job_click'),
        [kind === 'walkin' ? 'walkinId' : (kind === 'blog' ? 'postId' : 'jobId')]: slug,
        action: 'share',
        metadata: { platform }
      }).catch(() => {});
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

app.post('/api/track-filter', async (req, res) => {
  res.json({ success: true });
});

// ===== WHATSAPP HR REDIRECT (job cards — 1-click, no phone number in HTML) =====
app.get('/api/whatsapp-hr/:jobId', async (req, res) => {
  try {
    const snap = await getDoc(doc(db, 'jobs', req.params.jobId));
    if (!snap.exists()) return res.status(404).send('Job not found');

    const job = snap.data();
    if (!job.hrWhatsappEncrypted) {
      return res.status(404).send('No WhatsApp contact available');
    }

    let phone = '';
    try {
      phone = decryptData(job.hrWhatsappEncrypted);
    } catch (e) {
      console.error('WhatsApp decrypt error:', e);
      return res.status(500).send('Contact unavailable');
    }

    phone = String(phone || '').replace(/\D/g, '');
    if (phone.length === 10) phone = '91' + phone;
    if (!phone) return res.status(404).send('No WhatsApp contact available');

    const role = job.jobRole || 'this role';
    const company = job.companyName || 'the company';
    const msg = `Hi, I found this job on verifiedbpo.com and I'm interested in the ${role} position at ${company}. Please share more details.`;

    // Log click event (fire-and-forget — never blocks the redirect)
    trackEvent(req, { type: 'job_click', jobId: req.params.jobId, action: 'whatsapp' }).catch(() => {});

    return res.redirect(302, `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`);
  } catch (e) {
    console.error('WhatsApp redirect error:', e);
    return res.status(500).send('Error');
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

// ===== START =====
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`âœ… Server running on http://localhost:${PORT}`);
  console.log(`ðŸ“Š Admin: http://localhost:${PORT}/admin-login`);
});

module.exports = app;
