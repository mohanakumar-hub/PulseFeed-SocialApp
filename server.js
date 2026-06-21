require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const session = require('express-session');
const path = require('path');
const multer = require('multer');
const fs = require('fs');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(__dirname));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

if (!fs.existsSync('./uploads')) fs.mkdirSync('./uploads');

app.use(session({
    secret: 'pulse_feed_premium_secret_2026',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

// MongoDB Connection
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('PulseFeed Engine Active with Tagging, Comments & DMs!'))
    .catch(err => console.error(err));

// --- DATABASES SCHEMAS ---

const accountSchema = new mongoose.Schema({
    username: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    following: [{ type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser' }],
    followers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser' }]
});

const postSchema = new mongoose.Schema({
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser', required: true },
    authorName: { type: String, required: true },
    caption: { type: String, required: true },
    imagePath: { type: String, default: '' },
    tags: [{ type: String }], 
    likes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser' }],
    comments: [{ username: { type: String, required: true }, text: { type: String, required: true } }],
    timestamp: { type: Date, default: Date.now }
});

const chatMessageSchema = new mongoose.Schema({
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser', required: true },
    receiverId: { type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser', required: true },
    text: { type: String, required: true },
    timestamp: { type: Date, default: Date.now }
});

const notificationSchema = new mongoose.Schema({
    targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'PulseUser', required: true },
    text: { type: String, required: true },
    timestamp: { type: Date, default: Date.now }
});

const PulseUser = mongoose.model('PulseUser', accountSchema);
const PulsePost = mongoose.model('PulsePost', postSchema);
const PulseChat = mongoose.model('PulseChat', chatMessageSchema);
const PulseNotification = mongoose.model('PulseNotification', notificationSchema);

// Image Upload Engine Configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => { cb(null, 'uploads/'); },
    filename: (req, file, cb) => { cb(null, Date.now() + path.extname(file.originalname)); }
});
const uploadEngine = multer({ storage });

// Core App Route Router
app.get('/', (req, res) => {
    if (!req.session.userId) return res.redirect('/login.html');
    res.sendFile(path.join(__dirname, 'index.html'));
});

// --- AUTH API ROUTING ---

app.post('/api/auth/register', async (req, res) => {
    try {
        const { username, email, password } = req.body;
        const hash = await bcrypt.hash(password, 10);
        const user = new PulseUser({ username, email, password: hash, following: [], followers: [] });
        await user.save();
        req.session.userId = user._id; req.session.username = user.username;
        res.status(201).json({ message: 'Success' });
    } catch (err) { res.status(500).json({ error: 'System error' }); }
});

app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body;
    const user = await PulseUser.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.password))) return res.status(400).json({ error: 'Invalid parameters' });
    req.session.userId = user._id; req.session.username = user.username;
    res.json({ message: 'Success' });
});

app.get('/api/auth/profile', async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    res.json(await PulseUser.findById(req.session.userId).select('-password'));
});

// --- NETWORK FOLLOW CONTROLLERS ---

app.post('/api/user/follow/:id', async (req, res) => {
    const self = await PulseUser.findById(req.session.userId);
    const target = await PulseUser.findById(req.params.id);
    const idx = self.following.indexOf(target._id);

    if (idx === -1) {
        self.following.push(target._id);
        target.followers.push(self._id);
        await new PulseNotification({ targetUserId: target._id, text: `👤 @${self.username} started following you!` }).save();
    } else {
        self.following.splice(idx, 1);
        const fIdx = target.followers.indexOf(self._id);
        if (fIdx !== -1) target.followers.splice(fIdx, 1);
    }
    await self.save(); await target.save();
    res.json({ message: 'Synced' });
});

app.get('/api/user/followers', async (req, res) => res.json((await PulseUser.findById(req.session.userId).populate('followers', 'username')).followers));
app.get('/api/user/following', async (req, res) => res.json((await PulseUser.findById(req.session.userId).populate('following', 'username')).following));

// --- POST MATRIX ROUTING ---

app.post('/api/posts', uploadEngine.single('postImage'), async (req, res) => {
    let extractedTags = [];
    if(req.body.tagsText) {
        extractedTags = req.body.tagsText.split(',')
                                         .map(t => t.trim().toLowerCase())
                                         .filter(t => t.length > 0);
    }

    const post = new PulsePost({ 
        authorId: req.session.userId, 
        authorName: req.session.username, 
        caption: req.body.caption, 
        tags: extractedTags, 
        imagePath: req.file ? `/uploads/${req.file.filename}` : '' 
    });
    await post.save();
    res.status(201).json({ success: true });
});

app.get('/api/posts', async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    
    let queryConditions = {};
    if(req.query.tag) {
        queryConditions.tags = req.query.tag.toLowerCase(); 
    }

    const feed = await PulsePost.find(queryConditions).sort({ timestamp: -1 });
    res.json(feed);
});

app.post('/api/posts/:id/like', async (req, res) => {
    const post = await PulsePost.findById(req.params.id);
    const idx = post.likes.indexOf(req.session.userId);
    if (idx === -1) {
        post.likes.push(req.session.userId);
        if(post.authorId.toString() !== req.session.userId) {
            await new PulseNotification({ targetUserId: post.authorId, text: `❤️ @${req.session.username} liked your post: "${post.caption.substring(0, 15)}..."` }).save();
        }
    } else { post.likes.splice(idx, 1); }
    await post.save(); res.json(post);
});

// FIXED: COMMENT SUBMIT PIPE ROUTING LOGIC
app.post('/api/posts/:id/comment', async (req, res) => {
    try {
        const post = await PulsePost.findById(req.params.id);
        if (!post) return res.status(404).json({ error: 'Post not found' });

        post.comments.push({ username: req.session.username, text: req.body.text });
        await post.save();

        if (post.authorId && post.authorId.toString() !== req.session.userId) {
            await new PulseNotification({ 
                targetUserId: post.authorId, 
                text: `💬 @${req.session.username} commented: "${req.body.text.substring(0, 15)}..." on your post` 
            }).save();
        }
        res.json(post);
    } catch (err) {
        res.status(500).json({ error: 'Comment failed' });
    }
});

// --- CHAT INBOX SYSTEM DRIVERS ---

app.get('/api/chat/users', async (req, res) => res.json(await PulseUser.find().select('username')));

app.get('/api/chat/messages/:targetId', async (req, res) => {
    const current = req.session.userId;
    const target = req.params.targetId;
    const history = await PulseChat.find({
        $or: [
            { senderId: current, receiverId: target },
            { senderId: target, receiverId: current }
        ]
    }).sort({ timestamp: 1 });
    res.json(history);
});

app.post('/api/chat/send', async (req, res) => {
    try {
        const msg = new PulseChat({ senderId: req.session.userId, receiverId: req.body.receiverId, text: req.body.text });
        await msg.save();
        
        await new PulseNotification({ 
            targetUserId: req.body.receiverId, 
            text: `✉️ @${req.session.username} sent you a message: "${req.body.text.substring(0, 15)}..."` 
        }).save();

        res.status(201).json(msg);
    } catch (err) { res.status(500).json({ error: 'System error' }); }
});

// --- NOTIFICATIONS HUB ENGINE ---
app.get('/api/notifications', async (req, res) => res.json(await PulseNotification.find({ targetUserId: req.session.userId }).sort({ timestamp: -1 })));

app.post('/api/auth/logout', (req, res) => req.session.destroy(() => res.json({ message: 'Success' })));

app.listen(5000, () => console.log('PulseEngine Active with Tag Filter Core Features!'));