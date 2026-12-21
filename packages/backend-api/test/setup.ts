// Settings for tests: no real database is contacted.
process.env.SUPABASE_URL ||= 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
process.env.JWT_SECRET = 't3st-0nly-9f8e7d6c5b4a3210fedcba9876543210abcdef';
process.env.LOGIN_MAX_FAILURES = '5';
process.env.LOGIN_WINDOW_MINUTES = '15';
