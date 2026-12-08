/**
 * StudyOS — Academic Data Store
 * Pure JSON-structured data layer so a backend API can replace this seamlessly later.
 */

window.STUDY_DATA = {
  student: {
    defaultName: "Kanak",
    program: "B.Tech Computer Science & Engineering • Semester 1",
    semester: "Fall 2026"
  },

  subjects: [
    {
      id: "lac",
      code: "MA101",
      name: "Linear Algebra & Calculus",
      shortName: "Linear Algebra",
      credits: 4,
      color: "#38BDF8"
    },
    {
      id: "cprog",
      code: "CS101",
      name: "Fundamentals of C Programming",
      shortName: "C Programming",
      credits: 4,
      color: "#22D3EE"
    },
    {
      id: "bee",
      code: "EE101",
      name: "Basic Electrical Engineering",
      shortName: "Basic Electrical",
      credits: 4,
      color: "#A78BFA"
    },
    {
      id: "chem",
      code: "CH101",
      name: "Modern Engineering Chemistry",
      shortName: "Eng. Chemistry",
      credits: 3,
      color: "#34D399"
    },
    {
      id: "dti",
      code: "DT101",
      name: "Design Thinking & Innovation Lab",
      shortName: "DTI Lab",
      credits: 2,
      color: "#FBBF24"
    }
  ],

  topics: [
    // Linear Algebra & Calculus (MA101)
    {
      id: "matrices",
      subjectId: "lac",
      name: "Matrices & Determinants",
      score: 52,
      prerequisites: [],
      estHours: 3.5,
      summary: "Row reduction, rank, inverse matrices, and linear systems."
    },
    {
      id: "diff",
      subjectId: "lac",
      name: "Differentiation",
      score: 88,
      prerequisites: [],
      estHours: 1.5,
      summary: "Limits, chain rule, implicit derivatives, and Taylor series."
    },
    {
      id: "eigen",
      subjectId: "lac",
      name: "Eigenvalues & Eigenvectors",
      score: 58,
      prerequisites: ["matrices"],
      estHours: 3.0,
      summary: "Characteristic polynomials, diagonalization, and spectral properties."
    },
    {
      id: "partial_deriv",
      subjectId: "lac",
      name: "Partial Derivatives",
      score: 74,
      prerequisites: ["diff"],
      estHours: 2.0,
      summary: "Multivariable rates of change, Jacobians, and directional derivatives."
    },
    {
      id: "integrals",
      subjectId: "lac",
      name: "Multivariable Integration",
      score: 82,
      prerequisites: ["diff"],
      estHours: 2.0,
      summary: "Double/triple integrals and change of variables."
    },
    {
      id: "grad_descent",
      subjectId: "lac",
      name: "Gradient Descent",
      score: 63,
      prerequisites: ["partial_deriv", "matrices"],
      estHours: 2.5,
      summary: "Iterative optimization using gradient vectors and Hessian matrices."
    },
    {
      id: "pca",
      subjectId: "lac",
      name: "PCA",
      score: 71,
      prerequisites: ["eigen", "partial_deriv"],
      estHours: 2.5,
      summary: "Principal Component Analysis via covariance eigen-decomposition."
    },

    // Fundamentals of C Programming (CS101)
    {
      id: "c_basics",
      subjectId: "cprog",
      name: "Control Flow & Functions",
      score: 91,
      prerequisites: [],
      estHours: 1.0,
      summary: "Loops, conditionals, modular functions, and scope rules."
    },
    {
      id: "arrays_strings",
      subjectId: "cprog",
      name: "Arrays & Strings",
      score: 84,
      prerequisites: ["c_basics"],
      estHours: 1.5,
      summary: "Contiguous memory indexing, 2D arrays, and string buffers."
    },
    {
      id: "recursion",
      subjectId: "cprog",
      name: "Recursion & Stack Frames",
      score: 76,
      prerequisites: ["c_basics"],
      estHours: 2.0,
      summary: "Base cases, call stack activation records, and recurrence."
    },
    {
      id: "c_pointers",
      subjectId: "cprog",
      name: "C Pointers",
      score: 54,
      prerequisites: ["arrays_strings"],
      estHours: 4.0,
      summary: "Address arithmetic, dereferencing, pointer-to-pointer, and aliasing."
    },
    {
      id: "dyn_mem",
      subjectId: "cprog",
      name: "Dynamic Memory (malloc/free)",
      score: 66,
      prerequisites: ["c_pointers"],
      estHours: 2.5,
      summary: "Heap allocation, calloc/realloc, and leak prevention."
    },
    {
      id: "linked_lists",
      subjectId: "cprog",
      name: "Linked Lists",
      score: 61,
      prerequisites: ["c_pointers", "dyn_mem"],
      estHours: 3.0,
      summary: "Singly/doubly linked nodes, traversal, insertion, and reversal."
    },

    // Basic Electrical Engineering (EE101)
    {
      id: "ohms_kcl",
      subjectId: "bee",
      name: "KCL, KVL & Nodal Analysis",
      score: 85,
      prerequisites: ["matrices"],
      estHours: 2.0,
      summary: "Mesh and nodal linear equations solved via matrix inversion."
    },
    {
      id: "thevenin",
      subjectId: "bee",
      name: "Thevenin & Norton Theorems",
      score: 78,
      prerequisites: ["ohms_kcl"],
      estHours: 2.0,
      summary: "Equivalent resistance and maximum power transfer."
    },
    {
      id: "ac_phasors",
      subjectId: "bee",
      name: "AC Circuits & Phasors",
      score: 62,
      prerequisites: ["ohms_kcl", "diff"],
      estHours: 3.5,
      summary: "Sinusoidal steady state, complex impedance, and RLC resonance."
    },
    {
      id: "transformers",
      subjectId: "bee",
      name: "Single-Phase Transformers",
      score: 73,
      prerequisites: ["ac_phasors"],
      estHours: 2.0,
      summary: "Equivalent circuit, open/short circuit tests, and efficiency."
    },
    {
      id: "three_phase",
      subjectId: "bee",
      name: "Three-Phase Systems",
      score: 81,
      prerequisites: ["ac_phasors"],
      estHours: 2.0,
      summary: "Star-delta transformations and balanced power measurement."
    },

    // Modern Engineering Chemistry (CH101)
    {
      id: "atomic_orbitals",
      subjectId: "chem",
      name: "Molecular Orbital Theory",
      score: 86,
      prerequisites: [],
      estHours: 1.5,
      summary: "Bond order, LCAO diagrams, and paramagnetic behavior."
    },
    {
      id: "electrochem",
      subjectId: "chem",
      name: "Electrochemistry & Cells",
      score: 72,
      prerequisites: ["atomic_orbitals"],
      estHours: 2.0,
      summary: "Nernst equation, lithium-ion cells, and corrosion control."
    },
    {
      id: "polymers",
      subjectId: "chem",
      name: "Conducting Polymers",
      score: 89,
      prerequisites: ["atomic_orbitals"],
      estHours: 1.5,
      summary: "Polymerization mechanisms, doping, and biodegradable composites."
    },
    {
      id: "spectroscopy",
      subjectId: "chem",
      name: "UV-Vis & IR Spectroscopy",
      score: 79,
      prerequisites: ["atomic_orbitals"],
      estHours: 2.0,
      summary: "Vibrational modes, chromophores, and Beer-Lambert law."
    },

    // Design Thinking & Innovation Lab (DT101)
    {
      id: "empathy",
      subjectId: "dti",
      name: "Empathy & User Interviews",
      score: 94,
      prerequisites: [],
      estHours: 1.0,
      summary: "Contextual inquiry, persona mapping, and user journey logs."
    },
    {
      id: "problem_def",
      subjectId: "dti",
      name: "Problem Framing & HMW",
      score: 90,
      prerequisites: ["empathy"],
      estHours: 1.0,
      summary: "Point-of-view statements and root-cause framing."
    },
    {
      id: "ideation",
      subjectId: "dti",
      name: "SCAMPER & Ideation",
      score: 87,
      prerequisites: ["problem_def"],
      estHours: 1.5,
      summary: "Divergent brainstorming, crazy 8s, and feasibility matrices."
    },
    {
      id: "prototyping",
      subjectId: "dti",
      name: "Rapid Prototyping",
      score: 83,
      prerequisites: ["ideation"],
      estHours: 2.0,
      summary: "Low-fidelity wireframes, storyboards, and physical mockups."
    },
    {
      id: "usability",
      subjectId: "dti",
      name: "Usability Testing",
      score: 77,
      prerequisites: ["prototyping"],
      estHours: 1.5,
      summary: "Task completion metrics, think-aloud protocols, and iteration."
    }
  ],

  extracurricularNodes: [
    {
      id: "ec_cultural",
      name: "Cultural Club",
      category: "Extracurricular",
      schedule: "Tue 6:00 PM",
      prerequisites: [],
      summary: "Core creative arts & event coordination team at Student Activity Center."
    },
    {
      id: "ec_fest",
      name: "Annual Fest Prep",
      category: "Extracurricular",
      schedule: "Sat 11:00 AM",
      prerequisites: ["ec_cultural"],
      summary: "Stage logistics, visual direction, and campus showcase rehearsals."
    },
    {
      id: "ec_debate",
      name: "Debate & Club Pitch",
      category: "Extracurricular",
      schedule: "Bi-weekly",
      prerequisites: ["ec_cultural", "ideation"],
      summary: "Parliamentary debate and interdisciplinary team presentation prep."
    },
    {
      id: "ec_badminton",
      name: "Badminton Squad",
      category: "Extracurricular",
      schedule: "Mon & Thu 5:30 PM",
      prerequisites: [],
      summary: "Inter-hostel doubles training and stamina conditioning at Court B."
    }
  ],

  deadlines: [
    {
      id: "dl-1",
      title: "Unit Test 2: Matrices & Eigenvalues",
      subjectId: "lac",
      dueDate: "2026-12-06",
      time: "10:00 AM",
      type: "Exam",
      weight: "15% Internal"
    },
    {
      id: "dl-2",
      title: "C Lab Assignment: Singly Linked List",
      subjectId: "cprog",
      dueDate: "2026-12-08",
      time: "11:59 PM",
      type: "Submission",
      weight: "Lab Record"
    },
    {
      id: "dl-3",
      title: "BEE Quiz: AC Phasors & Impedance",
      subjectId: "bee",
      dueDate: "2026-12-10",
      time: "02:30 PM",
      type: "Quiz",
      weight: "10% Internal"
    },
    {
      id: "dl-4",
      title: "DTI Lab: Prototype Demo Pitch",
      subjectId: "dti",
      dueDate: "2026-12-11",
      time: "03:00 PM",
      type: "Presentation",
      weight: "20% Jury"
    },
    {
      id: "dl-5",
      title: "Chemistry Practical: Nernst Cell Titration",
      subjectId: "chem",
      dueDate: "2026-12-14",
      time: "09:30 AM",
      type: "Practical",
      weight: "15% Lab"
    },
    {
      id: "dl-6",
      title: "MA101 Problem Set: Gradient Descent",
      subjectId: "lac",
      dueDate: "2026-12-18",
      time: "06:00 PM",
      type: "Assignment",
      weight: "5% Bonus"
    },
    {
      id: "dl-7",
      title: "CS101 Mini Project: Memory Allocator Sim",
      subjectId: "cprog",
      dueDate: "2026-12-22",
      time: "11:59 PM",
      type: "Project",
      weight: "20% Internal"
    },
    {
      id: "dl-8",
      title: "End-Sem Prep Assessment: BEE + Math",
      subjectId: "bee",
      dueDate: "2026-12-27",
      time: "09:00 AM",
      type: "Exam",
      weight: "Mock Final"
    }
  ],

  weeklySchedule: {
    // Categories: "lecture", "deadline", "study", "extracurricular"
    // Note: Priority Study Blocks ("study") are auto-enriched in app.js from weak topics,
    // while keeping time slots clean and structured.
    days: [
      {
        key: "mon",
        label: "Mon",
        dateLabel: "Nov 30",
        items: [
          {
            category: "lecture",
            time: "09:00 – 10:00",
            title: "Linear Algebra Lecture",
            subjectId: "lac",
            meta: "LH-204 • Eigenvalues"
          },
          {
            category: "lecture",
            time: "11:00 – 12:30",
            title: "C Programming Lab",
            subjectId: "cprog",
            meta: "CS Lab 2 • Pointers"
          },
          {
            category: "extracurricular",
            time: "05:30 – 06:45",
            title: "Badminton Squad Practice",
            subjectId: null,
            meta: "Indoor Court B"
          }
        ]
      },
      {
        key: "tue",
        label: "Tue",
        dateLabel: "Dec 1",
        items: [
          {
            category: "lecture",
            time: "09:30 – 10:30",
            title: "Basic Electrical Engineering",
            subjectId: "bee",
            meta: "EE-102 • AC Phasors"
          },
          {
            category: "lecture",
            time: "02:00 – 04:00",
            title: "Engineering Chemistry Lab",
            subjectId: "chem",
            meta: "Chem Block • Titration"
          },
          {
            category: "extracurricular",
            time: "06:00 – 07:30",
            title: "Design & Cultural Club",
            subjectId: null,
            meta: "Student Activity Center"
          }
        ]
      },
      {
        key: "wed",
        label: "Wed",
        dateLabel: "Dec 2",
        items: [
          {
            category: "lecture",
            time: "10:00 – 11:00",
            title: "C Programming Theory",
            subjectId: "cprog",
            meta: "LH-105 • Linked Lists"
          },
          {
            category: "lecture",
            time: "02:00 – 04:00",
            title: "DTI Studio Workshop",
            subjectId: "dti",
            meta: "Maker Space • Prototype"
          }
        ]
      },
      {
        key: "thu",
        label: "Thu",
        dateLabel: "Dec 3",
        items: [
          {
            category: "lecture",
            time: "09:00 – 10:00",
            title: "Calculus Tutorial",
            subjectId: "lac",
            meta: "TR-12 • Gradient Descent"
          },
          {
            category: "lecture",
            time: "11:30 – 12:30",
            title: "Modern Eng. Chemistry",
            subjectId: "chem",
            meta: "LH-201 • Spectroscopy"
          },
          {
            category: "extracurricular",
            time: "05:30 – 06:45",
            title: "Badminton Doubles Match",
            subjectId: null,
            meta: "Sports Complex"
          }
        ]
      },
      {
        key: "fri",
        label: "Fri",
        dateLabel: "Dec 4",
        items: [
          {
            category: "lecture",
            time: "10:00 – 11:00",
            title: "BEE Problem Session",
            subjectId: "bee",
            meta: "LH-108 • Transformers"
          },
          {
            category: "lecture",
            time: "03:00 – 04:30",
            title: "DTI Lab Check-in",
            subjectId: "dti",
            meta: "Maker Space • Usability"
          }
        ]
      },
      {
        key: "sat",
        label: "Sat",
        dateLabel: "Dec 5",
        items: [
          {
            category: "extracurricular",
            time: "11:00 – 01:00",
            title: "Cultural Club Fest Prep",
            subjectId: null,
            meta: "Auditorium Wing"
          }
        ]
      },
      {
        key: "sun",
        label: "Sun",
        dateLabel: "Dec 6",
        items: []
      }
    ]
  },

  monthlyCalendar: {
    monthLabel: "December 2026",
    // Day 1 = Tuesday (Dec 1, 2026) -> 30-day sprint window rendered cleanly
    daysCount: 30,
    startWeekdayOffset: 1, // 0 = Mon, 1 = Tue
    heavyWeeks: [2, 3], // 1-indexed week rows with clustered exams/submissions
    examWindows: [
      { startDay: 6, endDay: 6, label: "MA101 Unit Test 2" },
      { startDay: 10, endDay: 11, label: "Quiz & Jury Window" },
      { startDay: 22, endDay: 28, label: "End-Sem Sprint Window" }
    ],
    events: [
      { day: 3, title: "Calc Problem Sheet", type: "study", subjectId: "lac" },
      { day: 6, title: "MA101 Unit Test 2", type: "exam", subjectId: "lac" },
      { day: 8, title: "C Linked List Lab Due", type: "submission", subjectId: "cprog" },
      { day: 10, title: "BEE Phasor Quiz", type: "exam", subjectId: "bee" },
      { day: 11, title: "DTI Prototype Pitch", type: "submission", subjectId: "dti" },
      { day: 12, title: "Cultural Fest Night", type: "extracurricular", subjectId: null },
      { day: 14, title: "Chem Titration Practical", type: "exam", subjectId: "chem" },
      { day: 18, title: "Gradient Descent Set", type: "submission", subjectId: "lac" },
      { day: 20, title: "Inter-Hostel Badminton", type: "extracurricular", subjectId: null },
      { day: 22, title: "C Allocator Mini Project", type: "submission", subjectId: "cprog" },
      { day: 27, title: "BEE + Math Mock Final", type: "exam", subjectId: "bee" }
    ]
  }
};
