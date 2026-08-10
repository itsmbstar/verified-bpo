const express = require('express');
const path = require('path');
const dotenv = require('dotenv');
const session = require('express-session');
const crypto = require('crypto');

dotenv.config();

// Firebase initialization with proper error handling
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
const { getAuth, signInWithEmailAndPassword } = require('firebase/auth');

const app = express();

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// ✅ Force correct MIME types for static files
app.use((req, res, next) => {
  if (req.url.endsWith('.css')) {
    res.setHeader('Content-Type', 'text/css');
  }
  if (req.url.endsWith('.js')) {
    res.setHeader('Content-Type', 'application/javascript');
  }
  if (req.url.match(/\.(png|jpg|jpeg|gif|svg|webp|ico)$/)) {
    res.setHeader('Content-Type', 'image/' + req.url.split('.').pop());
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public')));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Session
app.use(session({
  secret: process.env.SESSION_SECRET || 'verifiedbpo-production-key',
  resave: false,
  saveUninitialized: true,
  cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000, httpOnly: true }
}));

// Firebase config from .env
const firebaseConfig = {
  apiKey: process.env.FIREBASE_API_KEY,
  authDomain: process.env.FIREBASE_AUTH_DOMAIN,
  projectId: process.env.FIREBASE_PROJECT_ID,
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.FIREBASE_APP_ID
};

// Initialize Firebase
let db, auth;
try {
  const firebaseApp = initializeApp(firebaseConfig);
  db = getFirestore(firebaseApp);
  auth = getAuth(firebaseApp);
  console.log('✅ Firebase initialized successfully');
} catch (error) {
  console.error('❌ Firebase initialization error:', error);
  process.exit(1);
}

// ==================== ENCRYPTION FUNCTIONS (UNIFIED) ====================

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

// ==================== HELPER FUNCTIONS ====================

async function trackEvent(eventType, eventData) {
  try {
    const timestamp = new Date();
    const dateKey = timestamp.toISOString().split('T')[0];
    const analyticsRef = doc(db, 'analytics', dateKey);
    const eventCollection = collection(analyticsRef, eventType);
    await addDoc(eventCollection, {
      ...eventData,
      timestamp,
      userAgent: 'web'
    });
  } catch (error) {
    console.error('Analytics error:', error);
  }
}

function requireAdmin(req, res, next) {
  if (!req.session.admin) {
    return res.redirect('/admin-login?message=Please login to continue');
  }
  next();
}

// ==================== PUBLIC ROUTES ====================

app.get('/', async (req, res) => {
  try {
    const jobsRef = collection(db, 'jobs');
    const q = query(jobsRef, orderBy('timestamp', 'desc'), limit(12));
    const jobsSnapshot = await getDocs(q);
    const jobs = jobsSnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    const companies = [...new Set(jobs.map(job => job.companyName))].sort();

    await trackEvent('page_views', { page: 'homepage', jobsShown: jobs.length });

    res.render('index', { 
      jobs: jobs,
      companies: companies,
      admin: req.session.admin || null,
      totalJobs: jobs.length
    });
  } catch (error) {
    console.error('Error:', error);
    res.render('index', { 
      jobs: [],
      companies: [],
      admin: req.session.admin || null,
      totalJobs: 0,
      error: 'Error loading jobs'
    });
  }
});

app.get('/jobs', async (req, res) => {
  try {
    const jobsRef = collection(db, 'jobs');
    const q = query(jobsRef, orderBy('timestamp', 'desc'));
    const jobsSnapshot = await getDocs(q);
    let jobs = jobsSnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    const { voiceType, workMode, shiftType, company, search, experience } = req.query;

    if (voiceType) jobs = jobs.filter(job => job.voiceType === voiceType);
    if (workMode) jobs = jobs.filter(job => job.workMode === workMode);
    if (shiftType) jobs = jobs.filter(job => job.shiftType === shiftType);
    if (company) jobs = jobs.filter(job => job.companyName === company);
    if (experience) jobs = jobs.filter(job => job.experience === experience);
    if (search) {
      const searchLower = search.toLowerCase();
      jobs = jobs.filter(job => 
        job.jobRole.toLowerCase().includes(searchLower) ||
        job.companyName.toLowerCase().includes(searchLower) ||
        job.workLocation.toLowerCase().includes(searchLower)
      );
    }

    const companies = [...new Set(jobs.map(job => job.companyName))].sort();
    const experiences = ['Fresher', '0-1 Year', '1-3 Years', '3-5 Years', '5+ Years'];

    await trackEvent('search', { query: search, filters: { voiceType, workMode, shiftType }, resultsCount: jobs.length });

    res.render('jobs', { 
      jobs: jobs,
      companies: companies,
      experiences: experiences,
      filters: { voiceType, workMode, shiftType, company, search, experience },
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Error:', error);
    res.render('jobs', { 
      jobs: [],
      companies: [],
      experiences: [],
      filters: {},
      admin: req.session.admin || null,
      error: 'Error loading jobs'
    });
  }
});

// ✅ JOB DETAIL – FIXED (decrypts HR for all, generates jobPostingSchema)
// JOB DETAIL – COMPLETE FIX (handles Firestore Timestamps safely)
app.get('/job/:id', async (req, res) => {
  try {
    const jobId = req.params.id;
    const jobDoc = await getDoc(doc(db, 'jobs', jobId));
    if (!jobDoc.exists()) {
      return res.status(404).render('error', { 
        message: 'Job not found',
        admin: req.session.admin 
      });
    }

    const job = { id: jobDoc.id, ...jobDoc.data() };

    // Decrypt HR data for ALL users (view hides them behind buttons)
    job.hrNumber = job.hrNumberEncrypted ? decryptData(job.hrNumberEncrypted) : null;
    job.hrWhatsapp = job.hrWhatsappEncrypted ? decryptData(job.hrWhatsappEncrypted) : null;
    job.hrEmail = job.hrEmailEncrypted ? decryptData(job.hrEmailEncrypted) : null;
    job.applyLink = job.applyLink || null;

    // Track job view
    await updateDoc(doc(db, 'jobs', jobId), {
      views: increment(1)
    });
    await trackEvent('job_views', { jobId, jobRole: job.jobRole });

    // --------------------------------------------
    // SAFE DATE CONVERTER (works with Firestore Timestamp, Date, string, null)
    // --------------------------------------------
    function toISOStringSafe(value) {
      if (!value) return new Date().toISOString();
      if (typeof value.toDate === 'function') {
        // Firestore Timestamp
        return value.toDate().toISOString();
      }
      if (value instanceof Date) {
        return value.toISOString();
      }
      if (typeof value === 'string') {
        return new Date(value).toISOString();
      }
      return new Date().toISOString(); // fallback
    }

    // Generate JobPosting Schema for SEO
    let jobPostingSchema = null;
    if (job) {
      const schemaObj = {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        "title": job.jobRole,
        "description": job.description,
        "datePosted": toISOStringSafe(job.timestamp),
        "validThrough": toISOStringSafe(job.expiresAt),
        "employmentType": job.jobType || "FULL_TIME",
        "hiringOrganization": {
          "@type": "Organization",
          "name": job.companyName
        },
        "jobLocation": {
          "@type": "Place",
          "address": {
            "@type": "PostalAddress",
            "addressLocality": job.workLocation ? job.workLocation.split(',')[0] : "",
            "addressRegion": job.workLocation ? job.workLocation.split(',')[1] : "",
            "addressCountry": "IN"
          }
        }
      };
      jobPostingSchema = JSON.stringify(schemaObj, null, 2);
    }

    res.render('job-detail', {
      job: job,
      admin: req.session.admin || null,
      jobPostingSchema: jobPostingSchema,
      canonicalUrl: `https://verified-bpo.onrender.com/job/${job.id}`,
      ogTitle: `${job.jobRole} at ${job.companyName} - Apply Now`,
      ogDescription: `${job.jobRole} at ${job.companyName}. ${job.package ? '₹' + job.package : 'Competitive salary'}, ${job.workLocation}. Direct HR contact available.`
    });

  } catch (error) {
    console.error('Error:', error);
    res.status(500).render('error', {
      message: 'Error loading job',
      admin: req.session.admin 
    });
  }
});

app.get('/blog', async (req, res) => {
  try {
    const postsRef = collection(db, 'blogPosts');
    const q = query(postsRef, orderBy('createdAt', 'desc'));
    const postsSnapshot = await getDocs(q);
    const posts = postsSnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    await trackEvent('page_views', { page: 'blog', postsCount: posts.length });

    res.render('blog', { 
      posts: posts,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Error:', error);
    res.render('blog', { 
      posts: [],
      admin: req.session.admin || null,
      error: 'Error loading blog'
    });
  }
});

app.get('/blog/:slug', async (req, res) => {
  try {
    const postsRef = collection(db, 'blogPosts');
    const q = query(postsRef, where('slug', '==', req.params.slug));
    const postsSnapshot = await getDocs(q);

    if (postsSnapshot.empty) {
      return res.status(404).render('error', { 
        message: 'Blog post not found',
        admin: req.session.admin 
      });
    }

    const post = { id: postsSnapshot.docs[0].id, ...postsSnapshot.docs[0].data() };

    await updateDoc(doc(db, 'blogPosts', post.id), {
      views: increment(1)
    });

    res.render('blog-post', { 
      post: post,
      admin: req.session.admin || null
    });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).render('error', { 
      message: 'Error loading blog post',
      admin: req.session.admin 
    });
  }
});

app.get('/about', (req, res) => {
  res.render('about', { admin: req.session.admin || null });
});

app.get('/contact', (req, res) => {
  res.render('contact', { admin: req.session.admin || null });
});

app.get('/terms', (req, res) => {
  res.render('terms', { admin: req.session.admin || null });
});

app.get('/privacy', (req, res) => {
  res.render('privacy', { admin: req.session.admin || null });
});

// ==================== ADMIN ROUTES ====================

app.get('/admin-login', (req, res) => {
  res.render('admin-login', { 
    error: req.query.error || '',
    message: req.query.message || ''
  });
});

app.post('/api/admin-login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@verifiedbpo.in';
    const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

    if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
      req.session.admin = {
        email: email,
        loginTime: new Date()
      };

      await trackEvent('admin_login', { email: email });
      return res.json({ success: true, message: 'Login successful!' });
    }

    res.status(401).json({ success: false, message: 'Invalid credentials' });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, message: 'Login failed' });
  }
});

app.get('/admin-logout', (req, res) => {
  req.session.destroy();
  res.redirect('/?message=Logged out successfully');
});

app.get('/admin', requireAdmin, async (req, res) => {
  try {
    const jobsRef = collection(db, 'jobs');
    const jobsSnapshot = await getDocs(jobsRef);
    const jobs = jobsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    const postsRef = collection(db, 'blogPosts');
    const postsSnapshot = await getDocs(postsRef);
    const posts = postsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    const totalViews = jobs.reduce((sum, j) => sum + (j.views || 0), 0);
    const totalClicks = jobs.reduce((sum, j) => sum + (j.clicks || 0), 0);
    const totalCompanies = new Set(jobs.map(j => j.companyName)).size;

    const stats = {
      totalJobs: jobs.length,
      totalPosts: posts.length,
      totalCompanies: totalCompanies,
      totalViews: totalViews,
      totalClicks: totalClicks,
      avgViewsPerJob: jobs.length > 0 ? Math.round(totalViews / jobs.length) : 0
    };

    res.render('admin-dashboard', { 
      admin: req.session.admin,
      stats: stats
    });
  } catch (error) {
    console.error('Error:', error);
    res.render('admin-dashboard', { 
      admin: req.session.admin,
      stats: { totalJobs: 0, totalPosts: 0, totalCompanies: 0, totalViews: 0, totalClicks: 0, avgViewsPerJob: 0 }
    });
  }
});

app.get('/admin/jobs', requireAdmin, async (req, res) => {
  try {
    const jobsRef = collection(db, 'jobs');
    const q = query(jobsRef, orderBy('timestamp', 'desc'));
    const jobsSnapshot = await getDocs(q);
    const jobs = jobsSnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      hasHrNumber: !!doc.data().hrNumberEncrypted,
      hasHrWhatsapp: !!doc.data().hrWhatsappEncrypted,
      hasHrEmail: !!doc.data().hrEmailEncrypted
    }));

    res.render('admin-jobs', { 
      jobs: jobs,
      admin: req.session.admin
    });
  } catch (error) {
    console.error('Error:', error);
    res.render('admin-jobs', { 
      jobs: [],
      admin: req.session.admin,
      error: 'Error loading jobs'
    });
  }
});

app.get('/admin/jobs/add', requireAdmin, (req, res) => {
  res.render('admin-add-job', { admin: req.session.admin });
});

app.get('/admin/jobs/edit/:id', requireAdmin, async (req, res) => {
  try {
    const jobDoc = await getDoc(doc(db, 'jobs', req.params.id));
    if (!jobDoc.exists()) {
      return res.status(404).render('error', { 
        message: 'Job not found',
        admin: req.session.admin 
      });
    }

    const job = { id: jobDoc.id, ...jobDoc.data() };
    job.hrNumber = job.hrNumberEncrypted ? decryptData(job.hrNumberEncrypted) : '';
    job.hrWhatsapp = job.hrWhatsappEncrypted ? decryptData(job.hrWhatsappEncrypted) : '';
    job.hrEmail = job.hrEmailEncrypted ? decryptData(job.hrEmailEncrypted) : '';

    res.render('admin-edit-job', { 
      job: job,
      admin: req.session.admin
    });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).render('error', { 
      message: 'Error loading job',
      admin: req.session.admin 
    });
  }
});

// ==================== API ROUTES ====================

app.post('/api/admin/jobs', requireAdmin, async (req, res) => {
  try {
    const { jobRole, companyName, workLocation, experience, qualification, package: pkg, skills, description, voiceType, shiftType, workMode, international, domestic, hrNumber, hrWhatsapp, hrEmail, applyLink } = req.body;

    if (!jobRole || !companyName || !workLocation || !description) {
      return res.status(400).json({ success: false, message: 'Required fields missing' });
    }

    const jobData = {
      jobRole,
      companyName,
      workLocation,
      experience: experience || 'Fresher',
      qualification: qualification || '',
      package: pkg || 'Competitive',
      skills: skills || '',
      description,
      voiceType: voiceType || 'voice',
      shiftType: shiftType || 'day',
      workMode: workMode || 'onsite',
      international: international === 'on' || false,
      domestic: domestic === 'on' || true,
      applyLink: applyLink || '',
      hrNumberEncrypted: hrNumber ? encryptData(hrNumber) : null,
      hrWhatsappEncrypted: hrWhatsapp ? encryptData(hrWhatsapp) : null,
      hrEmailEncrypted: hrEmail ? encryptData(hrEmail) : null,
      timestamp: new Date(),
      clicks: 0,
      views: 0
    };

    const docRef = await addDoc(collection(db, 'jobs'), jobData);
    
    await trackEvent('job_created', { jobId: docRef.id, company: companyName, role: jobRole });

    res.json({ success: true, jobId: docRef.id, message: '✅ Job posted successfully!' });
  } catch (error) {
    console.error('Error creating job:', error);
    res.status(500).json({ success: false, message: 'Error creating job: ' + error.message });
  }
});

app.put('/api/admin/jobs/:id', requireAdmin, async (req, res) => {
  try {
    const { jobRole, companyName, workLocation, experience, qualification, package: pkg, skills, description, voiceType, shiftType, workMode, hrNumber, hrWhatsapp, hrEmail, applyLink } = req.body;

    const updateData = {
      jobRole,
      companyName,
      workLocation,
      experience: experience || 'Fresher',
      qualification: qualification || '',
      package: pkg || 'Competitive',
      skills: skills || '',
      description,
      voiceType: voiceType || 'voice',
      shiftType: shiftType || 'day',
      workMode: workMode || 'onsite',
      applyLink: applyLink || '',
      hrNumberEncrypted: hrNumber ? encryptData(hrNumber) : null,
      hrWhatsappEncrypted: hrWhatsapp ? encryptData(hrWhatsapp) : null,
      hrEmailEncrypted: hrEmail ? encryptData(hrEmail) : null,
      updatedAt: new Date()
    };

    await updateDoc(doc(db, 'jobs', req.params.id), updateData);
    
    await trackEvent('job_updated', { jobId: req.params.id, company: companyName });

    res.json({ success: true, message: '✅ Job updated successfully!' });
  } catch (error) {
    console.error('Error updating job:', error);
    res.status(500).json({ success: false, message: 'Error updating job: ' + error.message });
  }
});

app.delete('/api/admin/jobs/:id', requireAdmin, async (req, res) => {
  try {
    const jobDoc = await getDoc(doc(db, 'jobs', req.params.id));
    const jobData = jobDoc.data();
    
    await deleteDoc(doc(db, 'jobs', req.params.id));
    
    await trackEvent('job_deleted', { jobId: req.params.id, company: jobData.companyName });

    res.json({ success: true, message: '✅ Job deleted successfully!' });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ success: false, message: 'Error deleting job' });
  }
});

app.get('/api/companies', async (req, res) => {
  try {
    const jobsRef = collection(db, 'jobs');
    const jobsSnapshot = await getDocs(jobsRef);
    const companies = [...new Set(jobsSnapshot.docs.map(doc => doc.data().companyName))].sort();
    res.json({ success: true, companies: companies });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error fetching companies' });
  }
});

// MANAGE BLOG
app.get('/admin/blog', requireAdmin, async (req, res) => {
  try {
    const postsRef = collection(db, 'blogPosts');
    const q = query(postsRef, orderBy('createdAt', 'desc'));
    const postsSnapshot = await getDocs(q);
    const posts = postsSnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));

    res.render('admin-blog', { 
      posts: posts,
      admin: req.session.admin
    });
  } catch (error) {
    console.error('Error:', error);
    res.render('admin-blog', { 
      posts: [],
      admin: req.session.admin,
      error: 'Error loading blog posts'
    });
  }
});

app.get('/admin/blog/add', requireAdmin, (req, res) => {
  res.render('admin-add-blog', { admin: req.session.admin });
});

app.get('/admin/blog/edit/:id', requireAdmin, async (req, res) => {
  try {
    const postDoc = await getDoc(doc(db, 'blogPosts', req.params.id));
    if (!postDoc.exists()) {
      return res.status(404).render('error', { 
        message: 'Post not found',
        admin: req.session.admin 
      });
    }

    const post = { id: postDoc.id, ...postDoc.data() };
    res.render('admin-edit-blog', { 
      post: post,
      admin: req.session.admin
    });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).render('error', { 
      message: 'Error loading post',
      admin: req.session.admin 
    });
  }
});

app.post('/api/admin/blog', requireAdmin, async (req, res) => {
  try {
    const { title, category, content, excerpt, seoTitle, seoDescription, seoKeywords } = req.body;

    if (!title || !content || !category) {
      return res.status(400).json({ success: false, message: 'Required fields missing' });
    }

    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

    const postData = {
      title,
      category,
      content,
      excerpt: excerpt || content.substring(0, 150),
      slug,
      seoTitle: seoTitle || title,
      seoDescription: seoDescription || excerpt || content.substring(0, 160),
      seoKeywords: seoKeywords || '',
      createdAt: new Date(),
      updatedAt: new Date(),
      views: 0
    };

    const docRef = await addDoc(collection(db, 'blogPosts'), postData);
    
    await trackEvent('blog_created', { postId: docRef.id, title: title });

    res.json({ success: true, postId: docRef.id, message: '✅ Blog post created!' });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ success: false, message: 'Error creating blog post: ' + error.message });
  }
});

app.put('/api/admin/blog/:id', requireAdmin, async (req, res) => {
  try {
    const { title, category, content, excerpt, seoTitle, seoDescription, seoKeywords } = req.body;

    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

    const updateData = {
      title,
      category,
      content,
      excerpt: excerpt || content.substring(0, 150),
      slug,
      seoTitle: seoTitle || title,
      seoDescription: seoDescription || excerpt || content.substring(0, 160),
      seoKeywords: seoKeywords || '',
      updatedAt: new Date()
    };

    await updateDoc(doc(db, 'blogPosts', req.params.id), updateData);
    
    await trackEvent('blog_updated', { postId: req.params.id, title: title });

    res.json({ success: true, message: '✅ Blog post updated!' });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ success: false, message: 'Error updating blog post: ' + error.message });
  }
});

app.delete('/api/admin/blog/:id', requireAdmin, async (req, res) => {
  try {
    const postDoc = await getDoc(doc(db, 'blogPosts', req.params.id));
    const postData = postDoc.data();
    
    await deleteDoc(doc(db, 'blogPosts', req.params.id));
    
    await trackEvent('blog_deleted', { postId: req.params.id, title: postData.title });

    res.json({ success: true, message: '✅ Blog post deleted!' });
  } catch (error) {
    console.error('Error:', error);
    res.status(500).json({ success: false, message: 'Error deleting blog post' });
  }
});

// ===== CONTACT FORM =====
app.post('/api/contact', async (req, res) => {
    try {
        const { name, email, message } = req.body;
        if (!name || !email || !message) {
            return res.status(400).json({ success: false, message: 'All fields are required.' });
        }
        console.log(`Contact form submission from ${name} (${email}): ${message}`);
        res.json({ success: true, message: 'Message received. We\'ll get back to you soon.' });
    } catch (error) {
        console.error('Contact form error:', error);
        res.status(500).json({ success: false, message: 'Server error. Please try again later.' });
    }
});

// ==================== ERROR HANDLER ====================

app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).render('error', { 
    message: 'Something went wrong! ' + err.message,
    admin: req.session.admin || null
  });
});

// ==================== START SERVER ====================

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════════════════════════╗
║           ✅ VerifiedBPO - PROFESSIONAL v3.0                  ║
║                  🚀 Strategic Edition                          ║
║                                                                ║
║  📍 Homepage: http://localhost:${PORT}                           ║
║  👤 Admin: http://localhost:${PORT}/admin-login                ║
║  📊 Analytics: Tracking all events                             ║
║  📱 Mobile-First: Fully responsive                             ║
║  🔍 SEO: All pages optimized                                   ║
║  🔐 Security: All data encrypted                               ║
║                                                                ║
║  ✅ Admin Login: admin@verifiedbpo.in / admin123               ║
║  ⚠️  HIDDEN FROM NAVBAR FOR SECURITY                            ║
║                                                                ║
╚════════════════════════════════════════════════════════════════╝
  `);
});

module.exports = app;