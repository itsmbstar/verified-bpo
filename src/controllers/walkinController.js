const { db, initialized } = require('../firebase/index');
const { formatDate, getWalkinStatus, getDaysUntil, isJobExpired } = require('../utils/helpers');
const cities = require('../data/cities');
const { generateJobPostingSchema, generateEventSchema, generateBreadcrumbSchema } = require('../utils/schemaUtils');

// Get list of walk-ins (with filtering and pagination)
exports.getWalkins = async (req, res) => {
  try {
    const { city, timeframe, page = 1, limit = 10 } = req.query;
    const parseLimit = parseInt(limit) || 10;
    const offset = (page - 1) * parseLimit;

    let walkins = [];
    let total = 0;

    if (initialized && db) {
      try {
        let query = db.collection('walkins').where('verified', '==', true);

        // Only show upcoming and today walk-ins (not expired)
        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        query = query.where('dateTimestamp', '>=', todayStart);

        if (city && city !== 'all') {
          query = query.where('city', '==', city);
        }

        // Get total count
        const countSnapshot = await query.count().get();
        total = countSnapshot.data().count;

        // Get paginated results
        const snapshot = await query
          .orderBy('dateTimestamp', 'asc')
          .offset(offset)
          .limit(parseLimit)
          .get();

        const nowDate = new Date();
        walkins = snapshot.docs.map(doc => {
          const data = doc.data();
          const status = getWalkinStatus(data.dateTimestamp);
          return {
            id: doc.id,
            ...data,
            status,
            daysUntil: getDaysUntil(data.dateTimestamp),
            formattedDate: formatDate(data.date)
          };
        });

        // Filter by timeframe
        if (timeframe === 'week') {
          const oneWeekLater = new Date(nowDate.getTime() + 7 * 24 * 60 * 60 * 1000);
          walkins = walkins.filter(w => w.dateTimestamp <= oneWeekLater.getTime());
        } else if (timeframe === 'month') {
          const oneMonthLater = new Date(nowDate.getTime() + 30 * 24 * 60 * 60 * 1000);
          walkins = walkins.filter(w => w.dateTimestamp <= oneMonthLater.getTime());
        }

      } catch (dbError) {
        console.error('Database error in walk-in list:', dbError);
        // Return empty results on error
      }
    }

    res.render('walkin/list', {
      walkins,
      total,
      page: parseInt(page),
      pages: Math.ceil(total / limit),
      cities: CITIES,
      selectedCity: city || 'all',
      selectedTimeframe: timeframe || 'all'
    });
  } catch (error) {
    console.error('Error fetching walk-ins:', error);
    res.status(500).render('error', { message: 'Error loading walk-ins' });
  }
};

// Get walk-in detail by slug
exports.getWalkinBySlug = async (req, res) => {
  try {
    const { slug } = req.params;

    if (!initialized || !db) {
      return res.status(500).render('error', { message: 'Database not initialized' });
    }

    const query = await db.collection('walkins').where('slug', '==', slug).get();
    if (query.empty) {
      return res.status(404).render('error', { message: 'Walk-in not found' });
    }

    const walkInDoc = query.docs[0];
    const walkIn = walkInDoc.data();
    const status = getWalkinStatus(walkIn.dateTimestamp);

    // Increment clicks
    await db.collection('walkins').doc(walkInDoc.id).update({
      'clicks': admin.firestore.FieldValue.increment(1)
    }).catch(() => {});

    const eventDate = new Date(walkIn.dateTimestamp);

    // JobPosting Schema
    const jobPostingSchema = generateJobPostingSchema({
      ...walkIn,
      id: walkInDoc.id,
      createdAt: walkIn.createdAt
    });

    // Event Schema for walk-in
    const eventSchema = generateEventSchema({
      ...walkIn,
      id: walkInDoc.id,
      eventDate: eventDate.toISOString().split('T')[0]
    });

    // Breadcrumb schema
    const breadcrumbSchema = generateBreadcrumbSchema([
      { name: 'Home', url: 'https://verifiedbpo.com/' },
      { name: 'Walk-in Jobs', url: 'https://verifiedbpo.com/walk-in-jobs' },
      { name: walkIn.title, url: `https://verifiedbpo.com/walk-in/${slug}` }
    ]);

    // Get related walk-ins (same city, limit to 3, excluding current walk-in)
    let relatedWalkins = [];
    if (initialized && db) {
      try {
        const relatedQuery = await db.collection('walkins')
          .where('city', '==', walkIn.city)
          .where('verified', '==', true)
          .where('slug', '!=', slug)
          .orderBy('dateTimestamp', 'asc')
          .limit(3)
          .get();

        relatedWalkins = relatedQuery.docs.map(doc => {
          const data = doc.data();
          const relStatus = getWalkinStatus(data.dateTimestamp);
          return {
            id: doc.id,
            ...data,
            status: relStatus,
            daysUntil: getDaysUntil(data.dateTimestamp),
            formattedDate: formatDate(data.date)
          };
        }).filter(w => w.status === 'upcoming' || w.status === 'today'); // Only show upcoming/today related walk-ins
      } catch (dbError) {
        console.error('Database error in related walk-ins:', dbError);
        // Continue with empty related walkins
      }
    }

    res.render('walkin/detail', {
      walkIn: {
        ...walkIn,
        id: walkInDoc.id,
        status,
        daysUntil: getDaysUntil(walkIn.dateTimestamp),
        formattedDate: formatDate(walkIn.date),
        eventDate: eventDate.toISOString().split('T')[0]
      },
      relatedWalkins: relatedWalkins,
      cities: CITIES,
      jobPostingSchema: JSON.stringify(jobPostingSchema),
      eventSchema: JSON.stringify(eventSchema),
      breadcrumbSchema: JSON.stringify(breadcrumbSchema),
      title: `${walkIn.role} at ${walkIn.companyName} | VerifiedBPO`,
      metaDescription: `${walkIn.companyName} walk-in interview for ${walkIn.role} in ${cities.find(c => c.slug === walkIn.city)?.name || walkIn.city} on ${walkIn.date}.`
    });
  } catch (error) {
    console.error('Error fetching walk-in detail:', error);
    res.status(500).render('error', { message: 'Error loading walk-in details' });
  }
};

// Add walk-in (admin)
exports.addWalkin = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin?tab=walkins');
    }

    const {
      title, companyName, role, date, time, venue, city, experience,
      qualification, package: pkg, skills, description, contactName,
      contactPhone, contactEmail, whatsappNumber, documents, verified
    } = req.body;

    const baseSlug = slugify(`${role}-${companyName}-${city}`, { lower: true, remove: /[^\w\s-]/g });
    let slug = baseSlug;
    let counter = 1;
    let existing = await db.collection('walkins').where('slug', '==', slug).get();
    while (!existing.empty) {
      slug = `${baseSlug}-${counter}`;
      existing = await db.collection('walkins').where('slug', '==', slug).get();
      counter++;
    }

    const dateObj = new Date(date);
    const dateTimestamp = dateObj.getTime();

    let companyLogoUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(companyName)}&size=100&background=0066CC&color=fff`;
    if (req.file && initialized && bucket) {
      try {
        companyLogoUrl = await uploadToFirebaseStorage(req.file, 'company-logos');
      } catch (uploadError) {
        console.error('Error uploading company logo to Firebase Storage:', uploadError);
        // Fall back to UI Avatars if upload fails
        companyLogoUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(companyName)}&size=100&background=0066CC&color=fff`;
      }
    }

    const walkinData = {
      title,
      companyName,
      companyLogo: companyLogoUrl,
      role,
      date: formatDate(date),
      dateTimestamp,
      time,
      venue,
      city,
      experience,
      qualification,
      package: pkg,
      skills,
      description,
      contactName,
      contactPhone,
      contactEmail,
      whatsappNumber: whatsappNumber || contactPhone,
      documents,
      slug,
      verified: verified === 'on',
      status: getWalkinStatus(dateTimestamp),
      timestamp: Date.now(),
      clicks: 0
    };

    await db.collection('walkins').add(walkinData);
    req.flash('success', 'Walk-in added successfully');
    res.redirect('/admin?tab=walkins');
  } catch (error) {
    console.error('Error adding walk-in:', error);
    req.flash('error', 'Error adding walk-in: ' + error.message);
    res.redirect('/admin?tab=walkins');
  }
};

// Edit walk-in (admin)
exports.editWalkin = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin?tab=walkins');
    }

    const { id } = req.params;
    const {
      title, companyName, role, date, time, venue, city, experience,
      qualification, package: pkg, skills, description, contactName,
      contactPhone, contactEmail, whatsappNumber, documents, verified
    } = req.body;

    const docRef = db.collection('walkins').doc(id);
    const docSnapshot = await docRef.get();

    if (!docSnapshot.exists) {
      req.flash('error', 'Walk-in not found');
      return res.redirect('/admin?tab=walkins');
    }

    const dateObj = new Date(date);
    const dateTimestamp = dateObj.getTime();

    let companyLogoUrl = docSnapshot.data().companyLogo || `https://ui-avatars.com/api/?name=${encodeURIComponent(companyName)}&size=100&background=0066CC&color=fff`;
    if (req.file && initialized && bucket) {
      try {
        companyLogoUrl = await uploadToFirebaseStorage(req.file, 'company-logos');
      } catch (uploadError) {
        console.error('Error uploading company logo to Firebase Storage:', uploadError);
        // Keep the existing logo if upload fails
      }
    }

    const updateData = {
      title,
      companyName,
      role,
      date: formatDate(date),
      dateTimestamp,
      time,
      venue,
      city,
      experience,
      qualification,
      package: pkg,
      skills,
      description,
      contactName,
      contactPhone,
      contactEmail,
      whatsappNumber: whatsappNumber || contactPhone,
      documents,
      companyLogo: companyLogoUrl,
      verified: verified === 'on',
      status: getWalkinStatus(dateTimestamp)
    };

    await docRef.update(updateData);
    req.flash('success', 'Walk-in updated successfully');
    res.redirect('/admin?tab=walkins');
  } catch (error) {
    console.error('Error updating walk-in:', error);
    req.flash('error', 'Error updating walk-in: ' + error.message);
    res.redirect('/admin?tab=walkins');
  }
};

// Delete walk-in (admin)
exports.deleteWalkin = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin?tab=walkins');
    }

    const { id } = req.params;
    await db.collection('walkins').doc(id).delete();
    req.flash('success', 'Walk-in deleted successfully');
    res.redirect('/admin?tab=walkins');
  } catch (error) {
    console.error('Error deleting walk-in:', error);
    req.flash('error', 'Error deleting walk-in');
    res.redirect('/admin?tab=walkins');
  }
};

// Get walk-in data as JSON (for admin dashboard edit)
exports.getWalkinJson = async (req, res) => {
  try {
    if (!initialized || !db) {
      return res.status(500).json({ success: false, message: 'Database not initialized' });
    }

    const { id } = req.params;
    const walkinDoc = await db.collection('walkins').doc(id).get();
    if (!walkinDoc.exists) {
      return res.status(404).json({ success: false, message: 'Walk-in not found' });
    }

    const walkin = { id: walkinDoc.id, ...walkinDoc.data() };
    res.json({ success: true, data: walkin });
  } catch (error) {
    console.error('Error fetching walk-in JSON:', error);
    res.status(500).json({ success: false, message: 'Error loading walk-in' });
  }
};

// Render edit walk-in form (admin)
exports.renderEditWalkinForm = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin?tab=walkins');
    }

    const { id } = req.params;
    const walkinDoc = await db.collection('walkins').doc(id).get();
    if (!walkinDoc.exists) {
      req.flash('error', 'Walk-in not found');
      return res.redirect('/admin/walkins');
    }

    const walkin = { id: walkinDoc.id, ...walkinDoc.data() };
    res.render('admin-edit-walkin', { walkin, cities });
  } catch (error) {
    console.error('Error rendering edit walk-in form:', error);
    req.flash('error', 'Error loading walk-in for editing');
    res.redirect('/admin/walkins');
  }
};

module.exports = exports;