use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Flown,
    Upcoming,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Leg {
    pub id: i64,
    pub date: String,
    pub flight: String,
    pub airline: String,
    pub from: String,
    pub to: String,
    pub aircraft: String,
    pub status: Status,
    pub trip: Option<String>,
}
