const { db, initialized } = require('../firebase/index');
const { formatDate, getWalkinStatus } = require('../utils/helpers');

// Helper to get month label (MMM YYYY) from timestamp
function getMonthLabel(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('default', { month: 'short' }) + ' ' + date.getFullYear();
}

// Admin dashboard
exports.getAdminDashboard = async (req, res) => {
  try {
    let jobs = [], blogs = [], walkins = [];

    if (initialized && db) {
      try {
        const jobsSnapshot = await db.collection('jobs').get();
        jobs = jobsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        const blogSnapshot = await db.collection('blog').get();
        blogs = blogSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          createdAtFormatted: doc.data().createdAt ? formatDate(doc.data().createdAt) : 'N/A'
        }));

        const walkinsSnapshot = await db.collection('walkins').get();
        walkins = walkinsSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          status: getWalkinStatus(doc.data().dateTimestamp),
          formattedDate: formatDate(doc.data().date)
        }));

      } catch (dbError) {
        console.error('Database error in admin dashboard:', dbError);
      }
    }

    // Prepare analytics data for the last 6 months
    const monthsLabels = [];
    const jobsData = [];
    const blogsData = [];
    const walkinsData = [];
    const now = new Date();
    const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1); // inclusive

    // Initialize counts for each month
    const monthCounts = {};
    for (let i = 0; i < 6; i++) {
      const month = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthKey = month.getFullYear() + '-' + (month.getMonth() + 1);
      monthCounts[monthKey] = { jobs: 0, blogs: 0, walkins: 0 };
      monthsLabels.unshift(getMonthLabel(month));
    }

    // Count jobs
    jobs.forEach(job => {
      if (job.createdAt) {
        const date = new Date(job.createdAt);
        if (date >= sixMonthsAgo) {
          const monthKey = date.getFullYear() + '-' + (date.getMonth() + 1);
          if (monthCounts[monthKey]) {
            monthCounts[monthKey].jobs++;
          }
        }
      }
    });

    // Count blogs
    blogs.forEach(blog => {
      if (blog.createdAt) {
        const date = new Date(blog.createdAt);
        if (date >= sixMonthsAgo) {
          const monthKey = date.getFullYear() + '-' + (date.getMonth() + 1);
          if (monthCounts[monthKey]) {
            monthCounts[monthKey].blogs++;
          }
        }
      }
    });

    // Count walkins
    walkins.forEach(walkin => {
      if (walkin.createdAt) {
        const date = new Date(walkin.createdAt);
        if (date >= sixMonthsAgo) {
          const monthKey = date.getFullYear() + '-' + (date.getMonth() + 1);
          if (monthCounts[monthKey]) {
            monthCounts[monthKey].walkins++;
          }
        }
      }
    });

    monthCounts.forEach((counts, key) => {
      jobsData.push(counts.jobs);
      blogsData.push(counts.blogs);
      walkinsData.push(counts.walkins);
    });

    const { tab } = req.query;

    res.render('admin/dashboard', {
      tab: tab || 'overview',
      jobs,
      blogs,
      walkins,
      totalJobs: jobs.length,
      totalBlogs: blogs.length,
      totalWalkins: walkins.length,
      cities: require('../data/cities'),
      analytics: {
        monthsLabels,
        jobsData,
        blogsData,
        walkinsData
      }
    });
  } catch (error) {
    console.error('Error loading admin dashboard:', error);
    res.render('admin/dashboard', {
      tab: 'overview',
      jobs: [],
      blogs: [],
      walkins: [],
      totalJobs: 0,
      totalBlogs: 0,
      totalWalkins: 0,
      cities: require('../data/cities'),
      analytics: {
        monthsLabels: [],
        jobsData: [],
        blogsData: [],
        walkinsData: []
      }
    });
  }
};

// Admin job management (list)
exports.getAdminJobs = async (req, res) => {
  try {
    let jobs = [];

    if (initialized && db) {
      try {
        const jobsSnapshot = await db.collection('jobs')
          .orderBy('createdAt', 'desc')
          .get();
        jobs = jobsSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          createdAtFormatted: doc.data().createdAt ? new Date(doc.data().createdAt).toLocaleString() : 'N/A'
        }));

      } catch (dbError) {
        console.error('Database error in admin jobs:', dbError);
      }
    }

    res.render('admin/jobs', {
      jobs,
      cities: require('../data/cities'),
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational']
    });
  } catch (error) {
    console.error('Error loading admin jobs:', error);
    res.render('admin/jobs', {
      jobs: [],
      cities: require('../data/cities'),
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational']
    });
  }
};

// Admin walk-in management (list)
exports.getAdminWalkins = async (req, res) => {
  try {
    let walkins = [];

    if (initialized && db) {
      try {
        const walkinsSnapshot = await db.collection('walkins')
          .orderBy('dateTimestamp', 'desc')
          .get();
        walkins = walkinsSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          status: getWalkinStatus(doc.data().dateTimestamp),
          formattedDate: formatDate(doc.data().date)
        }));

      } catch (dbError) {
        console.error('Database error in admin walkins:', dbError);
      }
    }

    res.render('admin/walkins', {
      walkins,
      cities: require('../data/cities')
    });
  } catch (error) {
    console.error('Error loading admin walkins:', error);
    res.render('admin/walkins', {
      walkins: [],
      cities: require('../data/cities')
    });
  }
};

// Admin blog management (list)
exports.getAdminBlogs = async (req, res) => {
  try {
    let blogs = [];

    if (initialized && db) {
      try {
        const blogSnapshot = await db.collection('blog')
          .orderBy('createdAt', 'desc')
          .get();
        blogs = blogSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          createdAtFormatted: doc.data().createdAt ? new Date(doc.data().createdAt).toLocaleString() : 'N/A'
        }));

      } catch (dbError) {
        console.error('Database error in admin blog:', dbError);
      }
    }

    res.render('admin/blog', {
      blogs
    });
  } catch (error) {
    console.error('Error loading admin blog:', error);
    res.render('admin/blog', {
      blogs: []
    });
  }
};

module.exports = exports;

// Admin job management (list)
exports.getAdminJobs = async (req, res) => {
  try {
    let jobs = [];

    if (initialized && db) {
      try {
        const jobsSnapshot = await db.collection('jobs')
          .orderBy('createdAt', 'desc')
          .get();
        jobs = jobsSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          createdAtFormatted: doc.data().createdAt ? new Date(doc.data().createdAt).toLocaleString() : 'N/A'
        }));

      } catch (dbError) {
        console.error('Database error in admin jobs:', dbError);
      }
    }

    res.render('admin/jobs', {
      jobs,
      cities: require('../data/cities'),
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational']
    });
  } catch (error) {
    console.error('Error loading admin jobs:', error);
    res.render('admin/jobs', {
      jobs: [],
      cities: require('../data/cities'),
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational']
    });
  }
};

// Admin walk-in management (list)
exports.getAdminWalkins = async (req, res) => {
  try {
    let walkins = [];

    if (initialized && db) {
      try {
        const walkinsSnapshot = await db.collection('walkins')
          .orderBy('dateTimestamp', 'desc')
          .get();
        walkins = walkinsSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          status: getWalkinStatus(doc.data().dateTimestamp),
          formattedDate: formatDate(doc.data().date)
        }));

      } catch (dbError) {
        console.error('Database error in admin walkins:', dbError);
      }
    }

    res.render('admin/walkins', {
      walkins,
      cities: require('../data/cities')
    });
  } catch (error) {
    console.error('Error loading admin walkins:', error);
    res.render('admin/walkins', {
      walkins: [],
      cities: require('../data/cities')
    });
  }
};

// Admin blog management (list)
exports.getAdminBlogs = async (req, res) => {
  try {
    let blogs = [];

    if (initialized && db) {
      try {
        const blogSnapshot = await db.collection('blog')
          .orderBy('createdAt', 'desc')
          .get();
        blogs = blogSnapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data(),
          createdAtFormatted: doc.data().createdAt ? new Date(doc.data().createdAt).toLocaleString() : 'N/A'
        }));

      } catch (dbError) {
        console.error('Database error in admin blog:', dbError);
      }
    }

    res.render('admin/blog', {
      blogs
    });
  } catch (error) {
    console.error('Error loading admin blog:', error);
    res.render('admin/blog', {
      blogs: []
    });
  }
};

module.exports = exports;