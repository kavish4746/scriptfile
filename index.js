import mysql from "mysql2/promise";
import fs from "fs";
import csv from "csv-parser";
import { v4 as uuidv4 } from "uuid";

const DB_CONFIG = {
  host: "localhost",
  port: 5111,
  user: "metaweave_admin",
  password: "LUMI@1234",
  database: "copilot",
};

const CSV_FILE = "./answers.csv";

// Get mode from CLI args (default = overwrite)
const mode = process.argv[2] ? process.argv[2].toLowerCase() : "overwrite";

async function loadCsvMapping() {
  return new Promise((resolve, reject) => {
    const mapping = {};
    fs.createReadStream(CSV_FILE)
      .pipe(csv())
      .on("data", (row) => {
        if (row.answer_uid && row.answer) {
          mapping[row.answer_uid] = row.answer;
        }
      })
      .on("end", () => resolve(mapping))
      .on("error", reject);
  });
}

async function migrate() {
  const connection = await mysql.createConnection(DB_CONFIG);
  try {
    console.log(`⚙️ Running in [${mode}] mode`);

    // If overwrite mode → truncate table
    if (mode === "overwrite") {
      console.log("🗑️ Clearing copilot_train_questions...");
      await connection.execute("TRUNCATE TABLE copilot_train_questions");
    }

    console.log("📂 Loading CSV mapping...");
    const csvMapping = await loadCsvMapping();

    console.log("📥 Fetching feedback records...");
    const [feedbackRows] = await connection.execute(`
      SELECT feedback_id, question_id, user_id, training_answer_node_id
      FROM copilot_question_feedback
      WHERE training_answer_node_id IS NOT NULL
    `);

    console.log(`Found ${feedbackRows.length} trained questions.`);

    for (const row of feedbackRows) {
      const query = csvMapping[row.training_answer_node_id];
      if (!query) {
        console.warn(
          `⚠️ No query found in CSV for training_answer_node_id=${row.training_answer_node_id}`
        );
        continue;
      }

      const id = uuidv4();
      const createdAt = Date.now();

      try {
        await connection.execute(
          `INSERT INTO copilot_train_questions 
           (id, fk_question_id, fk_user_id, query, training_answer_node_id, created_at) 
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            id,
            row.question_id,
            row.user_id,
            query,
            row.training_answer_node_id,
            createdAt,
          ]
        );

        console.log(
          `✅ Inserted for training_answer_node_id=${row.training_answer_node_id}`
        );
      } catch (err) {
        if (err.code === "ER_DUP_ENTRY") {
          console.log(
            `⚠️ Duplicate skipped: question_id=${row.question_id}, user_id=${row.user_id}`
          );
        } else {
          console.error("❌ Insert failed:", err);
        }
      }
    }

    console.log("🎉 Migration completed.");
  } finally {
    await connection.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
});
