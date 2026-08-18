// Utility Helper Functions

/**
 * Format date string to a readable format
 * @param {string} dateString - Date string to format
 * @returns {string} - Formatted date (e.g., "15 Jan 2023")
 */
function formatDate(dateString) {
  if (!dateString) return '';
  const date = new Date(dateString);
  const options = { day: 'numeric', month: 'short', year: 'numeric' };
  return date.toLocaleDateString('en-IN', options);
}

/**
 * Get walk-in status based on date timestamp
 * @param {number} dateTimestamp - Timestamp of the walk-in date
 * @returns {string} - Status: 'today', 'upcoming', or 'expired'
 */
function getWalkinStatus(dateTimestamp) {
  if (!dateTimestamp) return 'expired';
  const now = new Date();
  const walkInDate = new Date(dateTimestamp);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const walkInDateOnly = new Date(walkInDate.getFullYear(), walkInDate.getMonth(), walkInDate.getDate());

  if (walkInDateOnly.getTime() === today.getTime()) {
    return 'today';
  } else if (walkInDateOnly.getTime() > today.getTime()) {
    return 'upcoming';
  } else {
    return 'expired';
  }
}

/**
 * Get days until the walk-in date
 * @param {number} dateTimestamp - Timestamp of the walk-in date
 * @returns {string} - Human readable time until the date (e.g., "TODAY", "2 days")
 */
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
  if (diffDays < 7) return `${diffDays} days`;
  if (diffDays < 30) return `${Math.ceil(diffDays / 7)} weeks`;
  return `${Math.ceil(diffDays / 30)} months`;
}

/**
 * Check if a job is expired (older than 21 days from creation)
 * @param {number} createdAtTimestamp - Timestamp when the job was created
 * @returns {boolean} - True if job is older than 21 days
 */
function isJobExpired(createdAtTimestamp) {
  if (!createdAtTimestamp) return true;
  const now = new Date();
  const createdAt = new Date(createdAtTimestamp);
  const diffTime = now.getTime() - createdAt.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays > 21;
}

module.exports = {
  formatDate,
  getWalkinStatus,
  getDaysUntil,
  isJobExpired
};