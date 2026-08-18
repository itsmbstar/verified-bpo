const { db, initialized } = require('../firebase/index');
const { formatDate, isJobExpired } = require('../utils/helpers');
const cities = require('../data/cities');
const { generateJobPostingSchema, generateBreadcrumbSchema } = require('../utils/schemaUtils');

// Get list of jobs (with filtering and pagination)
exports.getJobs = async (req, res) => {
  try {
    const { search, voiceType, workMode, shiftType, company, minSalary, maxSalary, dateFrom, dateTo, page = 1 } = req.query;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;

    let jobs = [];
    let total = 0;

    if (initialized && db) {
      try {
        let query = db.collection('jobs');

        // Filter out expired jobs (older than 21 days)
        const twentyOneDaysAgo = Date.now() - 21 * 24 * 60 * 60 * 1000;
        query = query.where('createdAt', '>=', twentyOneDaysAgo);

        // Apply filters
        if (search) {
          query = query.where('jobRole', '>=', search).where('jobRole', '<=', search + '');
        }
        if (voiceType && voiceType !== '') {
          query = query.where('voiceType', '==', voiceType);
        }
        if (workMode && workMode !== '') {
          query = query.where('workMode', '==', workMode);
        }
        if (shiftType && shiftType !== '') {
          query = query.where('shiftType', '==', shiftType);
        }
        if (company && company !== '') {
          query = query.where('companyName', '==', company);
        }
        // Salary range filter
        if (minSalary !== undefined && minSalary !== '') {
          query = query.where('minSalary', '>=', parseInt(minSalary));
        }
        if (maxSalary !== undefined && maxSalary !== '') {
          query = query.where('maxSalary', '<=', parseInt(maxSalary));
        }
        // Date range filter
        if (dateFrom !== undefined && dateFrom !== '') {
          const fromTimestamp = new Date(dateFrom).getTime();
          query = query.where('createdAt', '>=', fromTimestamp);
        }
        if (dateTo !== undefined && dateTo !== '') {
          const toTimestamp = new Date(dateTo).getTime();
          query = query.where('createdAt', '<=', toTimestamp);
        }

        // Get total count (for pagination)
        const countSnapshot = await query.count().get();
        total = countSnapshot.data().count;

        // Get paginated results
        const snapshot = await query
          .orderBy('createdAt', 'desc')
          .offset(offset)
          .limit(limit)
          .get();

        jobs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

      } catch (dbError) {
        console.error('Database error in jobs list:', dbError);
        // Return empty results on error
      }
    }

    // Get unique companies for filter dropdown
    let companies = [];
    if (initialized && db) {
      try {
        const companiesSnapshot = await db.collection('jobs')
          .orderBy('companyName')
          .get();
        companies = [...new Set(companiesSnapshot.docs.map(doc => doc.data().companyName))].filter(Boolean);
      } catch (e) {
        console.error('Error fetching companies:', e);
      }
    }

    res.render('jobs', {
      jobs,
      total,
      page: parseInt(page),
      pages: Math.ceil(total / limit),
      cities: CITIES,
      companies,
      jobTypes: ['voice', 'non-voice', 'semi-voice'],
      workModes: ['wfh', 'onsite', 'hybrid'],
      shiftTypes: ['day', 'night', 'rotational'],
      currentFilters: { search, voiceType, workMode, shiftType, company, minSalary, maxSalary, dateFrom, dateTo }
    });
  } catch (error) {
    console.error('Error fetching jobs:', error);
    res.status(500).render('error', { message: 'Error loading jobs' });
  }
};

// Get job detail by id
exports.getJobById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!initialized || !db) {
      return res.status(500).render('error', { message: 'Database not initialized' });
    }

    const jobDoc = await db.collection('jobs').doc(id).get();
    if (!jobDoc.exists) {
      return res.status(404).render('error', { message: 'Job not found' });
    }

    const job = jobDoc.data();

    // Check if job is expired (older than 21 days)
    const isExpired = isJobExpired(job.createdAt);

    // Increment views
    await db.collection('jobs').doc(id).update({
      views: admin.firestore.FieldValue.increment(1)
    }).catch(() => {});

    // Schema markup for JobPosting
    const jobPostingSchema = generateJobPostingSchema({
      ...job,
      id: jobDoc.id
    });

    // Breadcrumb schema
    const breadcrumbSchema = generateBreadcrumbSchema([
      { name: 'Home', url: 'https://verifiedbpo.com/' },
      { name: 'Jobs', url: 'https://verifiedbpo.com/jobs' },
      { name: job.jobRole, url: `https://verifiedbpo.com/job/${id}` }
    ]);

    res.render('job-detail', {
      job: {
        ...job,
        id: jobDoc.id,
        isExpired
      },
      cities: CITIES,
      jobPostingSchema: JSON.stringify(jobPostingSchema),
      breadcrumbSchema: JSON.stringify(breadcrumbSchema),
      title: `${job.jobRole} at ${job.companyName} | VerifiedBPO`,
      metaDescription: `${job.companyName} is hiring for ${job.jobRole} in ${job.city || 'India'}. Apply now for direct HR contact.`
    });
  } catch (error) {
    console.error('Error fetching job detail:', error);
    res.status(500).render('error', { message: 'Error loading job details' });
  }
};

// Add job (admin)
exports.addJob = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/jobs');
    }

    const {
      jobRole, companyName, employmentType, shiftType, workMode,
      address, city, state, pincode, experience, qualification,
      minSalary, maxSalary, skills, jobDescription, website,
      contactName, contactEmail, contactPhone
    } = req.body;

    // Generate slug
    const baseSlug = slugify(`${jobRole}-${companyName}-${city}`, { lower: true, remove: /[\s-]/g });
    let slug = baseSlug;
    let counter = 1;
    let existing = await db.collection('jobs').where('slug', '==', slug).get();
    while (!existing.empty) {
      slug = `${baseSlug}-${counter}`;
      existing = await db.collection('jobs').where('slug', '==', slug).get();
      counter++;
    }

    let companyLogoUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(companyName)}&size=200&background=0066CC&color=fff`;
    if (req.file && initialized && bucket) {
      try {
        companyLogoUrl = await uploadToFirebaseStorage(req.file, 'company-logos');
      } catch (uploadError) {
        console.error('Error uploading company logo to Firebase Storage:', uploadError);
        // Fall back to UI Avatars if upload fails
        companyLogoUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(companyName)}&size=200&background=0066CC&color=fff`;
      }
    }

    const jobData = {
      jobRole,
      companyName,
      employmentType,
      shiftType,
      workMode,
      address,
      city: city || '',
      state: state || '',
      pincode: pincode || '',
      experience,
      qualification,
      minSalary: minSalary ? parseInt(minSalary) : 0,
      maxSalary: maxSalary ? parseInt(maxSalary) : 0,
      skills: skills || '',
      jobDescription,
      website: website || '',
      contactName,
      contactEmail,
      contactPhone: contactPhone || '',
      companyLogo: companyLogoUrl,
      slug,
      createdAt: Date.now(),
      views: 0
    };

    await db.collection('jobs').add(jobData);
    req.flash('success', 'Job added successfully');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error('Error adding job:', error);
    req.flash('error', 'Error adding job: ' + error.message);
    res.redirect('/admin/jobs');
  }
};

// Edit job (admin)
exports.editJob = async (req, res) => {
  try {
    const { id } = req.params;

    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/jobs');
    }

    const jobRef = db.collection('jobs').doc(id);
    const jobDoc = await jobRef.get();
    if (!jobDoc.exists) {
      req.flash('error', 'Job not found');
      return res.redirect('/admin/jobs');
    }

    const {
      jobRole, companyName, employmentType, shiftType, workMode,
      address, city, state, pincode, experience, qualification,
      minSalary, maxSalary, skills, jobDescription, website,
      contactName, contactEmail, contactPhone
    } = req.body;

    // Generate slug if role, company, or city changed
    let slug = jobDoc.data().slug;
    const baseSlug = slugify(`${jobRole}-${companyName}-${city}`, { lower: true, remove: /[\s-]/g });
    if (jobDoc.data().jobRole !== jobRole || jobDoc.data().companyName !== companyName || jobDoc.data().city !== city) {
      let counter = 1;
      let testSlug = baseSlug;
      let existing = await db.collection('jobs').where('slug', '==', testSlug).get();
      while (!existing.empty) {
        testSlug = `${baseSlug}-${counter}`;
        existing = await db.collection('jobs').where('slug', '==', testSlug).get();
        counter++;
      }
      slug = testSlug;
    }

    let companyLogoUrl = jobDoc.data().companyLogo || `https://ui-avatars.com/api/?name=${encodeURIComponent(companyName)}&size=200&background=0066CC&color=fff`;
    if (req.file && initialized && bucket) {
      try {
        companyLogoUrl = await uploadToFirebaseStorage(req.file, 'company-logos');
      } catch (uploadError) {
        console.error('Error uploading company logo to Firebase Storage:', uploadError);
        // Keep the existing logo if upload fails
      }
    }

    const updateData = {
      jobRole,
      companyName,
      employmentType,
      shiftType,
      workMode,
      address,
      city: city || '',
      state: state || '',
      pincode: pincode || '',
      experience,
      qualification,
      minSalary: minSalary ? parseInt(minSalary) : 0,
      maxSalary: maxSalary ? parseInt(maxSalary) : 0,
      skills: skills || '',
      jobDescription,
      website: website || '',
      contactName,
      contactEmail,
      contactPhone: contactPhone || '',
      companyLogo: companyLogoUrl,
      slug,
      updatedAt: Date.now()
    };

    await jobRef.update(updateData);
    req.flash('success', 'Job updated successfully');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error('Error updating job:', error);
    req.flash('error', 'Error updating job: ' + error.message);
    res.redirect('/admin/jobs');
  }
};

// Delete job (admin)
exports.deleteJob = async (req, res) => {
  try {
    const { id } = req.params;

    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/jobs');
    }

    await db.collection('jobs').doc(id).delete();
    req.flash('success', 'Job deleted successfully');
    res.redirect('/admin/jobs');
  } catch (error) {
    console.error('Error deleting job:', error);
    req.flash('error', 'Error deleting job');
    res.redirect('/admin/jobs');
  }
};

// Render edit job form (admin)
exports.renderEditJobForm = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/jobs');
    }

    const { id } = req.params;
    const jobDoc = await db.collection('jobs').doc(id).get();
    if (!jobDoc.exists) {
      req.flash('error', 'Job not found');
      return res.redirect('/admin/jobs');
    }

    const job = { id: jobDoc.id, ...jobDoc.data() };
    res.render('admin-edit-job', { job, cities });
  } catch (error) {
    console.error('Error rendering edit job form:', error);
    req.flash('error', 'Error loading job for editing');
    res.redirect('/admin/jobs');
  }
};

module.exports = exports;