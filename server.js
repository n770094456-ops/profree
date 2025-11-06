
const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs').promises;
const path = require('path');
const multer = require('multer');
const archiver = require('archiver');
const unzipper = require('unzipper');

const app = express();
const PORT = 3000;

// =============================================
//  تعريف المسارات الرئيسية
// =============================================
const DATA_DIR = path.join(__dirname, 'data');
const PRODUCTS_DIR = path.join(DATA_DIR, 'products');
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
const HISTORY_PATH = path.join(DATA_DIR, 'history.json');
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');


// =============================================
//  إعداد Multer لرفع الملفات
// =============================================
const ensureDirExists = async (dirPath) => {
    try {
        await fs.access(dirPath);
    } catch (error) {
        console.log(`Directory not found at ${dirPath}, creating it.`);
        await fs.mkdir(dirPath, { recursive: true });
    }
};

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOADS_DIR);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const extension = path.extname(file.originalname);
        cb(null, file.fieldname + '-' + uniqueSuffix + extension);
    }
});

const upload = multer({ 
    storage: storage,
    limits: {
        fileSize: 10 * 1024 * 1024,
    }
});


// =============================================
//  Middleware
// =============================================
app.use(express.static('public'));
app.use('/uploads', express.static(UPLOADS_DIR));
const jsonParser = bodyParser.json({ limit: '50mb' });


// =============================================
//  وظائف مساعدة لقراءة وكتابة الملفات
// =============================================
const readJsonFile = async (filePath, defaultData) => {
    try {
        await fs.access(filePath);
        const data = await fs.readFile(filePath, 'utf-8');
        return JSON.parse(data);
    } catch (error) {
        await writeJsonFile(filePath, defaultData);
        return defaultData;
    }
};

const writeJsonFile = async (filePath, data) => {
    await ensureDirExists(path.dirname(filePath));
    await fs.writeFile(filePath, JSON.stringify(data, null, 2));
};

const initializeSystem = async () => {
    await ensureDirExists(DATA_DIR);
    await ensureDirExists(PRODUCTS_DIR);
    await ensureDirExists(UPLOADS_DIR);

    const defaultSettings = {
        adminPin: "123456",
        storeSettings: {},
        themeColors: {},
        categories: ['إلكترونيات', 'أزياء وملابس', 'أدوات منزلية', 'أغذية ومشروبات', 'خدمات'],
        lastProductNumber: 0
    };
    await readJsonFile(SETTINGS_PATH, defaultSettings);
    await readJsonFile(HISTORY_PATH, []);
};


// =============================================
//  الواجهات البرمجية (API Endpoints)
// =============================================

app.get('/api/initial-data', async (req, res) => {
    try {
        const settings = await readJsonFile(SETTINGS_PATH, {});
        const salesHistory = await readJsonFile(HISTORY_PATH, []);
        
        const productFiles = await fs.readdir(PRODUCTS_DIR);
        const products = await Promise.all(
            productFiles
                .filter(file => file.endsWith('.json'))
                .map(async (file) => {
                    const productData = await readJsonFile(path.join(PRODUCTS_DIR, file), null);
                    return productData;
                })
        );

        res.json({
            products: products.filter(p => p !== null),
            salesHistory: salesHistory,
            settings: settings
        });
    } catch (error) {
        console.error("Error fetching initial data:", error);
        res.status(500).json({ message: "Failed to load initial data." });
    }
});

// --- واجهات المنتجات (CRUD) ---
const productImagesHandler = upload.fields([
    { name: 'main_image', maxCount: 1 },
    { name: 'color_images', maxCount: 20 }
]);

app.post('/api/products', productImagesHandler, async (req, res) => {
    try {
        if (!req.body.productData) {
            return res.status(400).json({ message: "Product data is missing." });
        }
        
        let newProduct = JSON.parse(req.body.productData);
        
        if (req.files['main_image']) {
            newProduct.image = `/uploads/${req.files['main_image'][0].filename}`;
        }

        if (req.files['color_images']) {
            req.files['color_images'].forEach(file => {
                const colorEntryId = file.originalname;
                const color = newProduct.colors.find(c => c.id === colorEntryId);
                if (color) {
                    color.image = `/uploads/${file.filename}`;
                }
            });
        }
        
        const settings = await readJsonFile(SETTINGS_PATH, {});
        if (newProduct.number > settings.lastProductNumber) {
            settings.lastProductNumber = newProduct.number;
            await writeJsonFile(SETTINGS_PATH, settings);
        }

        await writeJsonFile(path.join(PRODUCTS_DIR, `${newProduct.id}.json`), newProduct);
        res.status(201).json({ message: 'Product created successfully', product: newProduct });

    } catch (error) {
        console.error("Error creating product:", error);
        res.status(500).json({ message: "Server error while creating product." });
    }
});

app.put('/api/products/:id', productImagesHandler, async (req, res) => {
    try {
        if (!req.body.productData) {
            return res.status(400).json({ message: "Product data is missing." });
        }

        const productId = req.params.id;
        const productFilePath = path.join(PRODUCTS_DIR, `${productId}.json`);
        
        let oldProductData = await readJsonFile(productFilePath, null);
        if (!oldProductData) {
            return res.status(404).json({ message: 'Product not found' });
        }
        
        let updatedProduct = JSON.parse(req.body.productData);

        // حذف الصورة الرئيسية القديمة إذا تم رفع واحدة جديدة
        if (req.files['main_image'] && oldProductData.image.startsWith('/uploads/')) {
            await fs.unlink(path.join(__dirname, 'public', oldProductData.image)).catch(err => console.error("Could not delete old main image:", err));
            updatedProduct.image = `/uploads/${req.files['main_image'][0].filename}`;
        }

        // معالجة صور الألوان
        if (req.files['color_images']) {
             for (const file of req.files['color_images']) {
                const colorEntryId = file.originalname;
                const color = updatedProduct.colors.find(c => c.id === colorEntryId);
                const oldColor = oldProductData.colors.find(c => c.id === colorEntryId);

                if (oldColor && oldColor.image.startsWith('/uploads/')) {
                    await fs.unlink(path.join(__dirname, 'public', oldColor.image)).catch(err => console.error("Could not delete old color image:", err));
                }

                if (color) {
                    color.image = `/uploads/${file.filename}`;
                }
            }
        }
        
        await writeJsonFile(productFilePath, updatedProduct);
        res.json({ message: 'Product updated successfully', product: updatedProduct });

    } catch (error) {
        console.error("Error updating product:", error);
        res.status(500).json({ message: "Server error while updating product." });
    }
});

app.delete('/api/products/:id', async (req, res) => {
    try {
        const productId = req.params.id;
        const productFilePath = path.join(PRODUCTS_DIR, `${productId}.json`);
        
        const productData = await readJsonFile(productFilePath, null);
        if (!productData) {
            return res.status(404).json({ message: 'Product not found' });
        }
        
        // حذف الصورة الرئيسية
        if (productData.image && productData.image.startsWith('/uploads/')) {
            await fs.unlink(path.join(__dirname, 'public', productData.image)).catch(e => console.error(e));
        }
        // حذف صور الألوان
        if (productData.colors) {
            for (const color of productData.colors) {
                if (color.image && color.image.startsWith('/uploads/')) {
                    await fs.unlink(path.join(__dirname, 'public', color.image)).catch(e => console.error(e));
                }
            }
        }

        await fs.unlink(productFilePath);
        res.json({ message: 'Product deleted successfully' });

    } catch (error) {
        console.error("Error deleting product:", error);
        res.status(500).json({ message: "Server error while deleting product." });
    }
});

// --- واجهات المبيعات والمرتجعات ---
app.post('/api/transactions', jsonParser, async (req, res) => {
    await writeJsonFile(HISTORY_PATH, req.body);
    res.json({ message: 'Transactions updated' });
});

// --- واجهات الإعدادات ---
app.post('/api/settings', jsonParser, async (req, res) => {
    const settings = await readJsonFile(SETTINGS_PATH, {});
    const { storeSettings, themeColors, categories } = req.body;
    if (storeSettings) settings.storeSettings = storeSettings;
    if (themeColors) settings.themeColors = themeColors;
    if (categories) settings.categories = [...new Set([...(settings.categories || []), ...categories])];
    await writeJsonFile(SETTINGS_PATH, settings);
    res.json({ message: 'Settings saved' });
});

app.post('/api/settings/pin', jsonParser, async (req, res) => {
    const settings = await readJsonFile(SETTINGS_PATH, {});
    settings.adminPin = req.body.newPin;
    await writeJsonFile(SETTINGS_PATH, settings);
    res.json({ message: 'PIN updated successfully' });
});

// --- واجهات النسخ الاحتياطي والاستعادة ---
app.get('/api/backup', (req, res) => {
    const archive = archiver('zip', { zlib: { level: 9 } });

    res.attachment('store_backup.zip');
    archive.pipe(res);
    archive.directory(DATA_DIR, false);
    archive.finalize();
});

app.post('/api/restore', upload.single('backupFile'), async (req, res) => {
    if (!req.file) {
        return res.status(400).send('No backup file uploaded.');
    }
    
    const backupPath = req.file.path;

    try {
        // حذف المحتوى القديم قبل الاستعادة
        await fs.rm(DATA_DIR, { recursive: true, force: true });
        await ensureDirExists(DATA_DIR);
        
        // فك ضغط الملف الجديد
        fs.createReadStream(backupPath)
            .pipe(unzipper.Extract({ path: path.join(__dirname) }))
            .on('finish', async () => {
                await fs.unlink(backupPath); // حذف الملف المؤقت
                res.json({ message: 'Restore successful' });
            });
            
    } catch (error) {
        console.error('Restore failed:', error);
        res.status(500).json({ message: 'Restore failed.' });
    }
});


// --- واجهات منطقة الخطر ---
app.delete('/api/clear-products', async (req, res) => {
    try {
        // حذف ملفات المنتجات
        const files = await fs.readdir(PRODUCTS_DIR);
        for (const file of files) {
            await fs.unlink(path.join(PRODUCTS_DIR, file));
        }

        // حذف الصور المرفوعة
        const imageFiles = await fs.readdir(UPLOADS_DIR);
        for (const file of imageFiles) {
            await fs.unlink(path.join(UPLOADS_DIR, file));
        }

        // إعادة تعيين رقم المنتج في الإعدادات
        const settings = await readJsonFile(SETTINGS_PATH, {});
        settings.lastProductNumber = 0;
        await writeJsonFile(SETTINGS_PATH, settings);

        res.json({ message: 'All products and images cleared' });
    } catch (error) {
        console.error("Error clearing all products:", error);
        res.status(500).json({ message: 'Failed to clear products.' });
    }
});

app.delete('/api/clear-sales', async (req, res) => {
    await writeJsonFile(HISTORY_PATH, []);
    res.json({ message: 'Sales history cleared' });
});


// بدء تشغيل الخادم
app.listen(PORT, async () => {
    await initializeSystem();
    console.log(`Server is running at http://localhost:${PORT}`);
    console.log(`Login page: http://localhost:${PORT}/login.html`);
});