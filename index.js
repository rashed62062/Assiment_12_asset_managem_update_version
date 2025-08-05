require("dotenv").config();
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const jwt = require("jsonwebtoken");

const morgan = require("morgan");
const bcrypt = require("bcrypt");


const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);

const app = express();
const port = process.env.PORT || 9000;

// CORS Options (Allow all origins for dev)
const corsOptions = {
  origin: "*",
  credentials: true,
};
// app.use(cors({
//   origin:[
//     'https://solosphare-e9359.web.app/',
//     'http://localhost:9000/'

//   ],
// }))

// Middleware
app.use(cors(corsOptions));
app.use(express.json());
app.use(cookieParser());
app.use(morgan("dev"));

// MongoDB connection
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.is6qs.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

// JWT Middleware
const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).send({ message: "Unauthorized access" });
  }

  const token = authHeader.split(" ")[1];

  jwt.verify(token, process.env.ACCESS_TOKEN_SECRET, (err, decoded) => {
    if (err) {
      return res.status(403).send({ message: "Forbidden access" });
    }

    req.decoded = decoded;
    next();
  });
};

const verifyHR = async (req, res, next) => {
  try {
    const email = req.decoded?.email;
    if (!email) {
      return res
        .status(401)
        .json({ message: "Unauthorized: No email in token" });
    }

    const user = await HRManagerCollection.findOne({ email });

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (user.role !== "hr") {
      return res.status(403).json({ message: "Forbidden: HR access required" });
    }

    req.hrUser = user; // optional: attach user for downstream use
    next();
  } catch (error) {
    console.error("Error in verifyHR middleware:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

let HRManagerCollection;
let assetsCollection;
let RequestCollection;
let usersCollection;
let PaymentCollection;

async function run() {
  try {
    // await client.connect();


    const db = client.db("Assets");
    assetsCollection = db.collection("AddAsset");
    RequestCollection = db.collection("RequestAsset");
    usersCollection = db.collection("users");
    HRManagerCollection = db.collection("Manager");
    PaymentCollection = db.collection("PaymentHistory");

    // JWT Token Creation
    app.post("/jwt", (req, res) => {
      const user = req.body;
      const token = jwt.sign(user, process.env.ACCESS_TOKEN_SECRET, {
        expiresIn: "2h",
      });
      res.send({ token });
    });

    //    HR verifies
    app.get("/users/admin/:email", verifyToken, async (req, res) => {
      const email = req.params.email;
      if (email !== req.decoded.email) {
        return res.status(403).send({ message: "unauthorized access" });
      }
      const query = { email: email };
      const user = await HRManagerCollection.findOne(query);
      let admin = false;
      if (user) {
        admin = user?.role === "hr";
      }
      res.send({ admin });
    });

    // payment verifies
    app.get("/payment/:email", verifyToken, async (req, res) => {
      const email = req.params.email;
      if (email !== req.decoded.email) {
        return res.status(403).send({ message: "unauthorized access" });
      }

      const query = { email: email };
      const payment = await PaymentCollection.findOne(query);
      let paymentStatus = false;
      if (payment) {
        paymentStatus = payment.email == email;
      }
      try {
        res.send({ paymentStatus });
      } catch (error) {
        console.error("Error checking payment status:", error);
        res.status(500).send({
          message: "An error occurred while checking payment status",
        });
      }
    });

    //  employees verifies
    app.get("/user/employee/:email", verifyToken, async (req, res) => {
      const email = req.params.email;

      if (email !== req.decoded.email) {
        return res.status(403).send({ message: "unauthorized access" });
      }

      const query = { "employees.email": email };
      const user = await HRManagerCollection.findOne(query);

      let employee = false;
      if (user) {
        const matchedEmployee = user.employees.find(
          (emp) => emp.email === email
        );
        if (matchedEmployee?.role === "employee") {
          employee = true;
        }
      }
      res.send({ employee });
    });

    app.get("/hr/:id", async (req, res) => {
      const { id } = req.params;

      try {
        const hr = await HRManagerCollection.findOne({ _id: new ObjectId(id) });

        if (!hr) {
          return res.status(404).json({ message: "HR not found" });
        }

        res.json(hr);
      } catch (err) {
        console.error("Error fetching HR data:", err.message);
        res.status(500).json({ message: "Server error" });
      }
    });

    app.patch("/hr/upgrade-package", async (req, res) => {
      try {
        const { package: newPackage } = req.body;

        // You must get user email from auth or req body. Here assuming it's sent from frontend (better to use token in real case)
        const email = req.user?.email || req.body.email;

        if (!email || !newPackage?.packageId) {
          return res.status(400).json({ message: "Missing required fields" });
        }

        const updateDoc = {
          $set: {
            package: {
              id: newPackage.packageId,
              price: newPackage.price,
              name:
                newPackage.maxEmployees === 5
                  ? "5 Members"
                  : newPackage.maxEmployees === 10
                  ? "10 Members"
                  : "20 Members",
              maxEmployees: newPackage.maxEmployees,
            },

            paymentStatus: "paid",
          },
        };

        const result = await HRManagerCollection.updateOne(
          { email },
          updateDoc
        );

        if (result.modifiedCount > 0) {
          res.json({ message: "Package upgraded successfully" });
        } else {
          res
            .status(404)
            .json({ message: "HR Manager not found or already updated" });
        }
      } catch (error) {
        console.error("Upgrade Package Error:", error);
        res.status(500).json({ message: "Internal Server Error" });
      }
    });

    // Register or update user
    app.post("/user", async (req, res) => {
      const user = req.body;
      const query = { email: user.email };
      const existingUser = await usersCollection.findOne(query);
      if (existingUser) {
        return res.send({ message: "User already exists", insertedId: null });
      }
      const result = await usersCollection.insertOne(user);
      res.send({
        message: "User inserted successfully",
        insertedId: result.insertedId,
      });
    });

    // Add asset
    app.post("/assets", verifyToken, async (req, res) => {
      const asset = req.body;
      const result = await assetsCollection.insertOne(asset);
      res.send(result);
    });

    //  Get HR by Email
    app.delete("/requests/:id", async (req, res) => {
      const id = req.params.id;
      const result = await RequestCollection.deleteOne({
        _id: new ObjectId(id),
      });
      res.send(result);
    });

    //  asset delete
    app.delete("/assets/:id", async (req, res) => {
      const id = req.params.id;
      const result = await assetsCollection.deleteOne({
        _id: new ObjectId(id),
      });
      res.send(result);
    });

    // GET HR by email
    app.get("/hr/email/:email",  async (req, res) => {
      const email = req.params.email;
      try {
        const hr = await HRManagerCollection.findOne(
          { email },
          {
            projection: {
              _id: 1,
              email: 1,
              package: 1,
              employees: 1,
            },
          }
        );

        if (!hr) return res.status(404).send({ error: "HR not found" });
        res.send(hr);
      } catch (err) {
        console.error("Error fetching HR by email:", err);
        res.status(500).send({ error: "Server error" });
      }
    });

    // HR Manager Registration Endpoint
    app.post("/hr/register", async (req, res) => {
      try {
        // Validate input
        if (!req.body || typeof req.body !== "object") {
          return res.status(400).json({
            success: false,
            message: "Invalid request body",
          });
        }

        const hr = req.body;

        // Required fields check
        const requiredFields = [
          "fullName",
          "companyName",
          "email",
          "password",
          "dateOfBirth",
          "package",
        ];
        const missingFields = requiredFields.filter((field) => !hr[field]);

        if (missingFields.length > 0) {
          return res.status(400).json({
            success: false,
            message: `Missing required fields: ${missingFields.join(", ")}`,
          });
        }

        // Validate email format
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(hr.email)) {
          return res.status(400).json({
            success: false,
            message: "Invalid email format",
          });
        }

        // Validate password strength
        if (hr.password.length < 8) {
          return res.status(400).json({
            success: false,
            message: "Password must be at least 8 characters",
          });
        }

        // Check for existing user
        const existingHR = await HRManagerCollection.findOne({
          email: hr.email,
        });
        if (existingHR) {
          return res.status(409).json({
            success: false,
            message: "Email already registered",
          });
        }

        // Hash password (using your bcrypt configuration)
        const saltRounds = 12; // Increased for better security
        const hashedPassword = await bcrypt.hash(hr.password, saltRounds);

        // Create HR document
        const hrDocument = {
          fullName: hr.fullName,
          companyName: hr.companyName,
          companyLogo: hr.companyLogo || null,
          email: hr.email,
          password: hashedPassword,
          dateOfBirth: new Date(hr.dateOfBirth),
          package: {
            id: hr.package.id,
            name: hr.package.name,
            price: hr.package.price,
            maxEmployees:
              hr.package.maxEmployees ||
              (hr.package.name.includes("5")
                ? 5
                : hr.package.name.includes("10")
                ? 10
                : hr.package.name.includes("20")
                ? 20
                : 0),
          },
          employees: [],
          createdAt: new Date(),
          status: "active",
          role: "hr",
          paymentStatus: "pending",
          emailVerified: false,
          Notice: [],
        };

        // Insert into database
        const result = await HRManagerCollection.insertOne(hrDocument);

        // Generate JWT token using your ACCESS_TOKEN_SECRET
        const token = jwt.sign(
          {
            id: result.insertedId,
            email: hr.email,
            role: "hr",
          },
          process.env.ACCESS_TOKEN_SECRET, // Using your provided secret
          { expiresIn: "7d" }
        );

        // Prepare response (excluding sensitive data)
        const responseData = {
          _id: result.insertedId,
          fullName: hr.fullName,
          companyName: hr.companyName,
          email: hr.email,
          package: hrDocument.package,
          createdAt: hrDocument.createdAt,
          status: "active",
        };

        // Send verification email (using your Nodemailer credentials)
        // try {
        //   const transporter = nodemailer.createTransport({
        //     service: 'gmail',
        //     auth: {
        //       user: process.env.NODEMAILER_USER,
        //       pass: process.env.NODEMAILER_PASS
        //     }
        //   });

        //   const mailOptions = {
        //     from: process.env.NODEMAILER_USER,
        //     to: hr.email,
        //     subject: 'Welcome to Our HR Platform',
        //     html: `<p>Hello ${hr.fullName},</p>
        //            <p>Your HR Manager account has been created successfully!</p>
        //            <p>Please verify your email by clicking this link:
        //            <a href="${process.env.CLIENT_URL}/verify-email?token=${token}">Verify Email</a></p>`
        //   };

        //   await transporter.sendMail(mailOptions);
        // } catch (emailError) {
        //   console.error('Email sending failed:', emailError);
        //   // Continue even if email fails
        // }

        res.status(201).json({
          success: true,
          message:
            "HR Manager registered successfully. Verification email sent.",
          data: responseData,
          token: token,
        });
      } catch (error) {
        console.error("HR Registration Error:", error);
        res.status(500).json({
          success: false,
          message: "Registration failed. Please try again.",
          error: error.message,
        });
      }
    });

    app.post(
      "/hr/:hrId/add-employee",
      verifyToken,
      verifyHR,
      async (req, res) => {
        const { hrId } = req.params;
        const { name, email } = req.body;

        // Input validation
        if (!ObjectId.isValid(hrId)) {
          return res.status(400).json({ message: "Invalid HR ID" });
        }
        if (!name || !email) {
          return res
            .status(400)
            .json({ message: "Name and email are required" });
        }

        const session = client.startSession(); // Start MongoDB session for transaction
        try {
          await session.withTransaction(async () => {
            // 1. Find HR manager
            const hr = await HRManagerCollection.findOne(
              { _id: new ObjectId(hrId) },
              { session }
            );
            if (!hr) {
              throw new Error("HR not found");
            }

            // 2. Check employee limit
            if (hr.employees.length >= hr.package.maxEmployees) {
              throw new Error("Employee limit reached");
            }

            // 3. Check if user exists and isn't already in a team
            const user = await usersCollection.findOne({ email }, { session });

            if (!user) {
              throw new Error("User not found in system");
            }
            if (user.teamId) {
              throw new Error("User already belongs to a team");
            }

            // 4. Create new employee record
            const newEmployee = {
              id: new ObjectId(),
              name,
              email,
              role: "employee",
              addedAt: new Date(),
              photoURL: user.photoURL || null,
            };

            // 5. Update HR manager's employees list
            await HRManagerCollection.updateOne(
              { _id: new ObjectId(hrId) },
              { $push: { employees: newEmployee } },
              { session }
            );

            // 6. Update user's teamId
            await usersCollection.updateOne(
              { email },
              { $set: { teamId: "Team12" } },
              { session }
            );

            res.json({
              success: true,
              message: "Employee added successfully",
              employee: newEmployee,
            });
          });
        } catch (error) {
          console.error("Error adding employee:", error);
          const statusCode = error.message.includes("not found")
            ? 404
            : error.message.includes("limit")
            ? 400
            : error.message.includes("belongs")
            ? 409
            : 500;
          res.status(statusCode).json({
            success: false,
            message: error.message,
          });
        } finally {
          await session.endSession();
        }
      }
    );

    app.get("/hr/by-id/:id", verifyToken, verifyHR, async (req, res) => {
      const { id } = req.params;
      if (!ObjectId.isValid(id))
        return res.status(400).send({ message: "Invalid HR ID" });

      try {
        const hr = await HRManagerCollection.findOne({ _id: new ObjectId(id) });
        if (!hr) return res.status(404).send({ message: "HR not found" });
        res.send(hr);
      } catch (error) {
        res.status(500).send({ message: "Internal server error" });
      }
    });

    app.post("/hr/notice/:email", async (req, res) => {
      const email = req.params.email;
      const { notice } = req.body;

      if (!notice) {
        return res.status(400).json({ message: "Notice is required" });
      }

      try {
        const result = await HRManagerCollection.updateOne(
          { email },
          { $push: { Notice: notice } }
        );

        if (result.modifiedCount === 0) {
          return res
            .status(404)
            .json({ message: "HR not found or already added" });
        }

        res.status(200).json({ message: "Notice added successfully" });
      } catch (error) {
        console.error("Error posting notice:", error);
        res.status(500).json({ message: "Server error" });
      }
    });

    // Get all assets
    app.delete("/employees/:id", verifyToken, verifyHR, async (req, res) => {
      try {
        const { id } = req.params;

        // Step 1: Validate ID
        if (!ObjectId.isValid(id)) {
          return res.status(400).json({ error: "Invalid employee ID format" });
        }

        const employeeObjectId = new ObjectId(id);

        // Step 2: Find HR Manager that contains the employee
        const hrManager = await HRManagerCollection.findOne({
          "employees.id": employeeObjectId,
        });

        if (!hrManager) {
          return res
            .status(404)
            .json({ error: "Employee not found in HRManagerCollection" });
        }

        // Step 3: Find the employee object from employees array
        const employee = hrManager.employees.find(
          (emp) => emp.id.toString() === id
        );

        if (!employee) {
          return res
            .status(404)
            .json({
              error: "Employee found in manager, but not matched in array",
            });
        }
        const employeeEmail = employee.email;

        // Step 4: Remove employee from HRManagerCollection
        const hrUpdateResult = await HRManagerCollection.updateOne(
          { "employees.id": employeeObjectId },
          { $pull: { employees: { id: employeeObjectId } } }
        );

        // Optional check
        if (hrUpdateResult.modifiedCount === 0) {
          return res
            .status(400)
            .json({
              error: "Failed to remove employee from HR manager's list",
            });
        }

        // Step 5: Update user's teamId to null in users collection
        const userUpdateResult = await usersCollection.updateOne(
          { email: employeeEmail },
          { $set: { teamId: null } }
        );

        if (userUpdateResult.matchedCount === 0) {
          return res
            .status(404)
            .json({ error: "User not found in users collection" });
        }

        // Final response
        res.status(200).json({
          message:
            "✅ Employee removed successfully and user's teamId set to null",
          deletedEmployeeEmail: employeeEmail,
        });
      } catch (error) {
        console.error("❌ Error deleting employee:", error);
        res.status(500).json({ error: "Internal server error" });
      }
    });

    app.get("/all-assets", async (req, res) => {
      const result = await assetsCollection.find().toArray();
      res.send(result);
    });

    // Get all users
    app.get("/all-users", async (req, res) => {
      const result = await usersCollection.find().toArray();
      res.send(result);
    });

    // Request asset
    app.post("/request-asset", async (req, res) => {
      const Request = req.body;
      const result = await RequestCollection.insertOne(Request);
      res.send(result);
    });

    // Get all requests without verifyJWT
    app.get("/requests-employee/:email", verifyToken, async (req, res) => {
      const email = req.params.email;
      const filter = { "HR.email": email };
      const result = await RequestCollection.find(filter).toArray();
      res.send(result);
    });
    //  HR-Limited Stock Items
    app.get("/asset/stock/:email", verifyToken, async (req, res) => {
      const email = req.params.email;
      const filter = { "HR.email": email };
      const result = await assetsCollection.find(filter).toArray();
      res.send(result);
    });

    app.get("/my-asset-collection/:email", async (req, res) => {
      const email = req.params.email;
      const filter = { "requestedBy.email": email };
      const result = await RequestCollection.find(filter).toArray();
      res.send(result);
    });

   app.get("/employee/company-info/:email", async (req, res) => {
  const { email } = req.params;

  try {
    const hr = await HRManagerCollection.findOne({
      "employees.email": email,
    });

    if (!hr) {
      return res.status(404).json({ message: "Not assigned to any company" });
    }

    const employees = hr.employees.map((emp) => ({
      id: emp.id?.$oid || emp.id,
      name: emp.name,
      email: emp.email,
      photoURL: emp.photoURL,
    }));

    const notices = (hr.Notice || []).map((note, index) => ({
      id: index + 1,
      title: note.title,
      message: note.message,
      note: note.note,
      date: note.date,
    }));

    res.json({
      companyName: hr.companyName,
      companyLogo: hr.companyLogo,
      totalEmployees: employees.length,
      employees,
      notices,
    });

  } catch (err) {
    console.error("Company info error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});


    // Add multiple users to a team
    app.post("/add-to-team", verifyToken, verifyHR, async (req, res) => {
      const { users, teamId } = req.body;
      if (!teamId || !users || !Array.isArray(users) || users.length === 0) {
        return res.status(400).send({ message: "Invalid data" });
      }

      try {
        const updatePromises = users.map((user) => {
          return usersCollection.updateOne(
            { _id: new ObjectId(user._id) },
            { $set: { teamId } }
          );
        });
        await Promise.all(updatePromises);
        res.send({
          success: true,
          message: "Users added to the team successfully",
        });
      } catch (err) {
        console.error("Error adding users to team:", err);
        res.status(500).send({ message: "Internal server error" });
      }
    });

    // Stripe payment intent
    // Route: POST /create-payment-intent
    app.post("/create-payment-intent", async (req, res) => {
      const { amount } = req.body;

      const paymentIntent = await stripe.paymentIntents.create({
        amount,
        currency: "usd",
        payment_method_types: ["card"],
      });

      res.send({ clientSecret: paymentIntent.client_secret });
    });
    //   payment info save
    app.post("/payments", async (req, res) => {
      const payment = req.body;
      const result = await PaymentCollection.insertOne(payment);
      res.send(result);
    });

    // Update request status (approve/reject)
    app.patch("/requests/:id/status", async (req, res) => {
      const { id } = req.params;
      const { status } = req.body;

      if (!ObjectId.isValid(id))
        return res.status(400).send({ message: "Invalid ID" });

      const allowed = ["approved", "rejected", "pending"];
      if (!allowed.includes(status))
        return res.status(400).send({ message: "Invalid status" });

      try {
        const result = await RequestCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { status } }
        );

        res.send(
          result.modifiedCount
            ? { message: `Status changed to ${status}` }
            : {
                message:
                  "No update made. Request not found or already updated.",
              }
        );
      } catch (err) {
        console.error("Update error:", err);
        res.status(500).send({ message: "Internal server error" });
      }
    });

    //   Total payment
    app.get("/total-payment/:email", async (req, res) => {
      const email = req.params.email;
      const filter = { email: email };
      try {
        const result = await PaymentCollection.find(filter).toArray();
        res.send(result);
      } catch (err) {
        console.error("not funded ", err);
        res.status(500).send({ message: "not Matched " });
      }
    });

    // await client.db("admin").command({ ping: 1 });
    // console.log("Connected to MongoDB successfully!");
  } catch (err) {
    console.error(err);
  }
}

run().catch(console.dir);

app.get("/", (req, res) => {
  res.send("Hello from Asset Management server!");
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
