// src/services/indexingService.js
const { google } = require('googleapis');
const { JWT } = require('google-auth-library');

class IndexingService {
  constructor() {
    this.indexing = null;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;
    try {
      const auth = new JWT({
        email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
        scopes: ['https://www.googleapis.com/auth/indexing'],
      });
      this.indexing = google.indexing({ version: 'v3', auth });
      this.initialized = true;
      console.log('✅ Google Indexing API initialized');
    } catch (error) {
      console.error('❌ Indexing API init failed:', error.message);
      throw error;
    }
  }

  async notifyJobPublished(url) {
    await this.ensureInit();
    if (!this.indexing) return;
    try {
      const response = await this.indexing.urlNotifications.publish({
        requestBody: { url, type: 'URL_UPDATED' },
      });
      console.log(`✅ Indexing notification sent for ${url}`);
      return response.data;
    } catch (error) {
      console.error(`❌ Indexing notification failed for ${url}:`, error.message);
    }
  }

  async notifyJobDeleted(url) {
    await this.ensureInit();
    if (!this.indexing) return;
    try {
      const response = await this.indexing.urlNotifications.publish({
        requestBody: { url, type: 'URL_DELETED' },
      });
      console.log(`✅ Deletion notification sent for ${url}`);
      return response.data;
    } catch (error) {
      console.error(`❌ Deletion notification failed for ${url}:`, error.message);
    }
  }

  async ensureInit() {
    if (!this.initialized) await this.initialize();
  }
}

module.exports = new IndexingService();