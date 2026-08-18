const { db, initialized } = require('../firebase/index');
const cities = require('../data/cities');
const { generateBlogPostingSchema, generateBreadcrumbSchema } = require('../utils/schemaUtils');

// Get list of blogs (with filtering and pagination)
exports.getBlogs = async (req, res) => {
  try {
    const { category, page = 1, limit = 10 } = req.query;
    const parseLimit = parseInt(limit) || 10;
    const offset = (page - 1) * parseLimit;

    let blogs = [];
    let total = 0;

    if (initialized && db) {
      try {
        let query = db.collection('blog');

        if (category && category !== '') {
          query = query.where('category', '==', category);
        }

        // Get total count
        const countSnapshot = await query.count().get();
        total = countSnapshot.data().count;

        // Get paginated results
        const snapshot = await query
          .orderBy('createdAt', 'desc')
          .offset(offset)
          .limit(parseLimit)
          .get();

        blogs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

      } catch (dbError) {
        console.error('Database error in blog list:', dbError);
        // Return empty results on error
      }
    }

    // Get categories for filter
    let categories = [];
    if (initialized && db) {
      try {
        const categoriesSnapshot = await db.collection('blog')
          .orderBy('category')
          .get();
        categories = [...new Set(categoriesSnapshot.docs.map(doc => doc.data().category))].filter(Boolean);
      } catch (e) {
        console.error('Error fetching categories:', e);
      }
    }

    res.render('blog/list', {
      blogs,
      total,
      page: parseInt(page),
      pages: Math.ceil(total / limit),
      categories,
      currentCategory: category || ''
    });
  } catch (error) {
    console.error('Error fetching blogs:', error);
    res.status(500).render('error', { message: 'Error loading blogs' });
  }
};

// Get blog detail by slug
exports.getBlogBySlug = async (req, res) => {
  try {
    const { slug } = req.params;

    if (!initialized || !db) {
      return res.status(500).render('error', { message: 'Database not initialized' });
    }

    const blogDoc = await db.collection('blog').where('slug', '==', slug).limit(1).get();
    if (blogDoc.empty) {
      return res.status(404).render('error', { message: 'Blog not found' });
    }

    const blog = blogDoc.docs[0].data();

    // Increment views
    await db.collection('blog').doc(blogDoc.docs[0].id).update({
      views: admin.firestore.FieldValue.increment(1)
    }).catch(() => {});

    // BlogPosting schema
    const blogPostingSchema = generateBlogPostingSchema({
      ...blog,
      id: blogDoc.docs[0].id
    });

    res.render('blog/detail', {
      blog: {
        ...blog,
        id: blogDoc.docs[0].id
      },
      blogPostingSchema: JSON.stringify(blogPostingSchema),
      title: `${blog.title} | VerifiedBPO`,
      metaDescription: blog.excerpt || blog.content.substring(0, 160)
    });
  } catch (error) {
    console.error('Error fetching blog detail:', error);
    res.status(500).render('error', { message: 'Error loading blog details' });
  }
};

// Add blog (admin)
exports.addBlog = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/blog');
    }

    const {
      title, excerpt, content, author, tags, category
    } = req.body;

    // Generate slug
    const baseSlug = slugify(title, { lower: true, strict: true });
    let slug = baseSlug;
    let counter = 1;
    let existing = await db.collection('blog').where('slug', '==', slug).get();
    while (!existing.empty) {
      slug = `${baseSlug}-${counter}`;
      existing = await db.collection('blog').where('slug', '==', slug).get();
      counter++;
    }

    let featuredImageUrl = '/images/default-blog.jpg';
    if (req.file && initialized && bucket) {
      try {
        featuredImageUrl = await uploadToFirebaseStorage(req.file, 'blog-images');
      } catch (uploadError) {
        console.error('Error uploading featured image to Firebase Storage:', uploadError);
        // Fall back to default image if upload fails
        featuredImageUrl = '/images/default-blog.jpg';
      }
    }

    const blogData = {
      title,
      excerpt: excerpt || '',
      content: content || '',
      author: author || 'VerifiedBPO Team',
      tags: tags || '',
      category: category || '',
      featuredImage: featuredImageUrl,
      slug,
      createdAt: Date.now(),
      views: 0
    };

    await db.collection('blog').add(blogData);
    req.flash('success', 'Blog added successfully');
    res.redirect('/admin/blog');
  } catch (error) {
    console.error('Error adding blog:', error);
    req.flash('error', 'Error adding blog: ' + error.message);
    res.redirect('/admin/blog');
  }
};

// Edit blog (admin)
exports.editBlog = async (req, res) => {
  try {
    const { id } = req.params;

    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/blog');
    }

    const blogRef = db.collection('blog').doc(id);
    const blogDoc = await blogRef.get();
    if (!blogDoc.exists) {
      req.flash('error', 'Blog not found');
      return res.redirect('/admin/blog');
    }

    const {
      title, excerpt, content, author, tags, category
    } = req.body;

    // Generate slug if title changed
    let slug = blogDoc.data().slug;
    const baseSlug = slugify(title, { lower: true, strict: true });
    if (blogDoc.data().title !== title) {
      let counter = 1;
      let testSlug = baseSlug;
      let existing = await db.collection('blog').where('slug', '==', testSlug).get();
      while (!existing.empty) {
        testSlug = `${baseSlug}-${counter}`;
        existing = await db.collection('blog').where('slug', '==', testSlug).get();
        counter++;
      }
      slug = testSlug;
    }

    let featuredImageUrl = blogDoc.data().featuredImage || '/images/default-blog.jpg';
    if (req.file && initialized && bucket) {
      try {
        featuredImageUrl = await uploadToFirebaseStorage(req.file, 'blog-images');
      } catch (uploadError) {
        console.error('Error uploading featured image to Firebase Storage:', uploadError);
        // Keep the existing featured image if upload fails
      }
    }

    const updateData = {
      title,
      excerpt: excerpt || '',
      content: content || '',
      author: author || 'VerifiedBPO Team',
      tags: tags || '',
      category: category || '',
      featuredImage: featuredImageUrl,
      slug,
      updatedAt: Date.now()
    };

    await blogRef.update(updateData);
    req.flash('success', 'Blog updated successfully');
    res.redirect('/admin/blog');
  } catch (error) {
    console.error('Error updating blog:', error);
    req.flash('error', 'Error updating blog: ' + error.message);
    res.redirect('/admin/blog');
  }
};

// Delete blog (admin)
exports.deleteBlog = async (req, res) => {
  try {
    const { id } = req.params;

    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/blog');
    }

    await db.collection('blog').doc(id).delete();
    req.flash('success', 'Blog deleted successfully');
    res.redirect('/admin/blog');
  } catch (error) {
    console.error('Error deleting blog:', error);
    req.flash('error', 'Error deleting blog');
    res.redirect('/admin/blog');
  }
};

// Get blog data as JSON (for admin dashboard edit)
exports.getBlogJson = async (req, res) => {
  try {
    if (!initialized || !db) {
      return res.status(500).json({ success: false, message: 'Database not initialized' });
    }

    const { id } = req.params;
    const blogDoc = await db.collection('blog').doc(id).get();
    if (!blogDoc.exists) {
      return res.status(404).json({ success: false, message: 'Blog not found' });
    }

    const blog = { id: blogDoc.id, ...blogDoc.data() };
    res.json({ success: true, data: blog });
  } catch (error) {
    console.error('Error fetching blog JSON:', error);
    res.status(500).json({ success: false, message: 'Error loading blog' });
  }
};

// Render edit blog form (admin)
exports.renderEditBlogForm = async (req, res) => {
  try {
    if (!initialized || !db) {
      req.flash('error', 'Database not initialized');
      return res.redirect('/admin/blog');
    }

    const { id } = req.params;
    const blogDoc = await db.collection('blog').doc(id).get();
    if (!blogDoc.exists) {
      req.flash('error', 'Blog not found');
      return res.redirect('/admin/blog');
    }

    const blog = { id: blogDoc.id, ...blogDoc.data() };
    res.render('admin-edit-blog', { blog });
  } catch (error) {
    console.error('Error rendering edit blog form:', error);
    req.flash('error', 'Error loading blog for editing');
    res.redirect('/admin/blog');
  }
};

module.exports = exports;