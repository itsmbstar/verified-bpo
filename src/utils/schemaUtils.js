// Schema Markup Generation Utilities
const cities = require('../data/cities');

/**
 * Generate JobPosting schema for a job
 * @param {Object} job - Job object
 * @returns {Object} - JSON-LD schema object
 */
function generateJobPostingSchema(job) {
  return {
    "@context": "https://schema.org/",
    "@type": "JobPosting",
    "title": job.jobRole,
    "description": job.jobDescription,
    "identifier": {
      "@type": "PropertyValue",
      "propertyID": "job_id",
      "value": job.id
    },
    "datePosted": job.createdAt ? new Date(job.createdAt).toISOString().split('T')[0] : null,
    "validThrough": job.createdAt ? new Date(job.createdAt + 21 * 24 * 60 * 60 * 1000).toISOString().split('T')[0] : null, // 21 days later
    "employmentType": job.employmentType || "FULL_TIME",
    "hiringOrganization": {
      "@type": "Organization",
      "name": job.companyName,
      "sameAs": job.website || undefined,
      "logo": job.companyLogo || undefined
    },
    "jobLocation": {
      "@type": "Place",
      "address": {
        "@type": "PostalAddress",
        "streetAddress": job.address || "",
        "addressLocality": job.city || "",
        "addressRegion": job.state || "",
        "postalCode": job.pincode || "",
        "addressCountry": "IN"
      }
    },
    "baseSalary": {
      "@type": "MonetaryAmount",
      "currency": "INR",
      "value": {
        "@type": "QuantitativeValue",
        "value": job.minSalary ? parseInt(job.minSalary) : 0,
        "unitText": "MONTH"
      }
    },
    "industry": "BPO",
    "occupationalCategory": job.role || "",
    "skills": job.skills?.split(',') || []
  };
}

/**
 * Generate Event schema for a walk-in
 * @param {Object} walkin - Walk-in object
 * @returns {Object} - JSON-LD schema object
 */
function generateEventSchema(walkin) {
  return {
    "@context": "https://schema.org",
    "@type": "Event",
    "name": `${walkin.role} at ${walkin.companyName}`,
    "description": walkin.description,
    "startDate": walkin.eventDate, // YYYY-MM-DD
    "endDate": walkin.eventDate, // Same day event
    "eventAttendanceMode": "https://schema.org/OfflineEventAttendanceMode",
    "eventStatus": "https://schema.org/EventScheduled",
    "location": {
      "@type": "Place",
      "name": walkin.venue,
      "address": {
        "@type": "PostalAddress",
        "streetAddress": walkin.venue,
        "addressLocality": cities.find(c => c.slug === walkin.city)?.name || walkin.city,
        "addressRegion": "India",
        "addressCountry": "IN"
      }
    },
    "offers": {
      "@type": "Offer",
      "url": `https://verifiedbpo.com/walk-in/${walkin.slug}`,
      "price": "0",
      "priceCurrency": "INR",
      "availability": "https://schema.org/InStock"
    },
    "organizer": {
      "@type": "Organization",
      "name": walkin.companyName
    }
  };
}

/**
 * Generate BreadcrumbList schema
 * @param {Array} items - Breadcrumb items array of {name, url}
 * @returns {Object} - JSON-LD schema object
 */
function generateBreadcrumbSchema(items) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": items.map((item, index) => ({
      "@type": "ListItem",
      "position": index + 1,
      "name": item.name,
      "item": item.url
    }))
  };
}

/**
 * Generate Organization schema
 * @param {Object} orgData - Organization data
 * @returns {Object} - JSON-LD schema object
 */
function generateOrganizationSchema(orgData) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "name": orgData.name || "VerifiedBPO",
    "url": orgData.url || "https://verifiedbpo.com",
    "logo": orgData.logo || "https://verifiedbpo.com/logo.png",
    "sameAs": [
      orgData.facebook || "",
      orgData.twitter || "",
      orgData.linkedin || ""
    ].filter(Boolean),
    "contactPoint": [{
      "@type": "ContactPoint",
      "telephone": orgData.phone || "",
      "contactType": "Customer Service",
      "areaServed": "IN",
      "availableLanguage": ["English", "Hindi"]
    }]
  };
}

/**
 * Generate FAQPage schema
 * @param {Array} faqs - Array of {question, answer} objects
 * @returns {Object} - JSON-LD schema object
 */
function generateFAQSchema(faqs) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": faqs.map(faq => ({
      "@type": "Question",
      "name": faq.question,
      "acceptedAnswer": {
        "@type": "Answer",
        "text": faq.answer
      }
    }))
  };
}

module.exports = {
  generateJobPostingSchema,
  generateEventSchema,
  generateBreadcrumbSchema,
  generateOrganizationSchema,
  generateFAQSchema
};