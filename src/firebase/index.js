// Firebase Configuration and Initialization
const admin = require('firebase-admin');

// Check if we have the required env variables
const hasServiceAccount = process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL;

let db;
let bucket;
let initialized = false;

try {
  if (hasServiceAccount) {
    const serviceAccount = {
      type: process.env.FIREBASE_TYPE || 'service_account',
      project_id: process.env.FIREBASE_PROJECT_ID,
      private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
      private_key: process.env.FIREBASE_PRIVATE_KEY ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n') : undefined,
      client_email: process.env.FIREBASE_CLIENT_EMAIL,
      client_id: process.env.FIREBASE_CLIENT_ID,
      auth_uri: process.env.FIREBASE_AUTH_URI || 'https://accounts.google.com/o/oauth2/auth',
      token_uri: process.env.FIREBASE_TOKEN_URI || 'https://oauth2.googleapis.com/token',
      auth_provider_x509_cert_url: process.env.FIREBASE_AUTH_PROVIDER_X509_CERT_URL || 'https://www.googleapis.com/oauth2/v1/certs',
      client_x509_cert_url: process.env.FIREBASE_CLIENT_X509_CERT_URL,
    };

    // ✅ Check if already initialized
    if (!admin.apps || admin.apps.length === 0) {
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        storageBucket: `${process.env.FIREBASE_PROJECT_ID}.appspot.com`
      });
      console.log('✅ Firebase Admin initialized successfully');
    } else {
      console.log('ℹ️ Firebase Admin already initialized');
    }

    db = admin.firestore();
    bucket = admin.storage().bucket();
    initialized = true;
  } else {
    console.warn('⚠️ Firebase Admin credentials missing. Using fallback mode.');
    // Create a mock db for development (will throw errors if used)
    db = {
      collection: () => {
        throw new Error('Firebase not initialized. Please check your .env file.');
      }
    };
    bucket = {
      file: () => {
        return {
          save: () => { throw new Error('Firebase not initialized'); },
          getPublicUrl: () => { return ''; }
        };
      }
    };
  }
} catch (error) {
  console.error('❌ Firebase initialization error:', error.message);
  console.log('⚠️ Running in limited mode. Database operations will fail.');
  db = {
    collection: () => {
      throw new Error('Firebase initialization failed. Check your .env file.');
    }
  };
  bucket = {
    file: () => {
      return {
        save: () => { throw new Error('Firebase initialization failed'); },
        getPublicUrl: () => { return ''; }
      };
    }
  };
}

module.exports = { db, bucket, initialized };