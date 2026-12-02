#include "filmix.h"

#include <algorithm>
#include <string>
#include <vector>

#include "esphome/core/log.h"

namespace esphome::filmix {

using tessera::Font;
namespace ui = tessera::ui;

static const char *const TAG = "filmix";

class FilmixTile : public tessera::Tile {
 public:
  explicit FilmixTile(Filmix *plugin) : plugin_(plugin) {}

  void create(const tessera::TileContext &context) override {
    tile_ = context.tile;
    title_ = ui::label(context.parent, Font::TITLE, theme::INK);
    lv_obj_set_width(title_, context.width);
    lv_obj_set_pos(title_, 0, 0);
    ui::set_text(title_, "Filmix");

    hint_ = ui::label(context.parent, Font::BODY, theme::MUTED);
    lv_obj_set_width(hint_, context.width);
    lv_obj_set_pos(hint_, 0, ui::line_height(Font::TITLE) + ui::px(5));
    ui::set_text(hint_, plugin_->text("tile_hint"));
  }

  void on_tap() override {
    ESP_LOGI(TAG, "Tile tap received: tile=%d plugin_id=%s", tile_, plugin_->plugin_id());
    tessera::open_card(plugin_->plugin_id(), "browse", "", tile_);
  }

  void on_theme() override {
    ui::set_color(title_, theme::INK);
    ui::set_color(hint_, theme::MUTED);
  }

 private:
  Filmix *plugin_;
  int tile_ = -1;
  lv_obj_t *title_{};
  lv_obj_t *hint_{};
};

class FilmixCard : public tessera::Card {
 public:
  explicit FilmixCard(Filmix *plugin) : plugin_(plugin) {}

  ~FilmixCard() override {
    if (plugin_->open_card_ == this) plugin_->open_card_ = nullptr;
  }

  void open(const tessera::CardContext &context) override {
    ESP_LOGI(TAG, "Card opened: width=%d height=%d", context.width, context.height);
    parent_ = context.parent;
    width_ = context.width;
    height_ = context.height;
    // Filmix dark media-player skin. Keep all geometry relative to the panel size.
    lv_obj_set_style_bg_color(parent_, ui::color(theme::INK), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(parent_, 255, LV_PART_MAIN);
    result_step_ = ui::px(42);
    header_ = make_label(Font::TITLE, 0, 0);
    note_ = make_label(Font::BODY, 0, ui::line_height(Font::TITLE) + ui::px(4));
    query_label_ = make_label(Font::BODY_LARGE, 0, ui::px(50));
    keyboard_ = make_label(Font::BODY, 0, ui::px(90));
    const int keyboard_space = std::max(ui::px(80), height_ - ui::px(94));
    keyboard_row_height_ = std::max(ui::px(20), std::min(ui::px(38), keyboard_space / 4));
    lv_obj_set_style_text_line_space(
        keyboard_, std::max(0, keyboard_row_height_ - ui::line_height(Font::BODY)), 0);
    voice_ = make_label(Font::BODY_LARGE, 0, ui::px(58));
    season_ = make_label(Font::BODY_LARGE, 0, ui::px(100));
    episode_ = make_label(Font::BODY_LARGE, 0, ui::px(142));
    quality_ = make_label(Font::BODY_LARGE, 0, ui::px(100));
    device_ = make_label(Font::BODY_LARGE, 0, ui::px(142));
    action_ = make_label(Font::TITLE, 0, ui::px(190));
    for (int i = 0; i < MAX_RESULTS; ++i) {
      result_rows_[i] = make_label(Font::BODY_LARGE, 0, ui::px(58 + i * 42));
      style_surface(result_rows_[i], ui::color(theme::MUTED), ui::color(theme::INK), ui::px(8));
      lv_obj_set_height(result_rows_[i], ui::px(36));
    }
    style_surface(header_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(10));
    style_surface(note_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(7));
    style_surface(query_label_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(10));
    style_surface(keyboard_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(10));
    style_surface(voice_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(8));
    style_surface(season_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(8));
    style_surface(episode_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(8));
    style_surface(quality_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(8));
    style_surface(device_, ui::color(theme::MUTED), ui::color(theme::INK), ui::px(8));
    style_surface(action_, ui::color(theme::INK), ui::color(theme::MUTED), ui::px(10));
    lv_obj_set_height(header_, ui::px(38));
    lv_obj_set_height(note_, ui::px(28));
    lv_obj_set_height(query_label_, ui::px(34));
    lv_obj_set_height(keyboard_, std::max(ui::px(80), height_ - ui::px(94)));
    lv_obj_set_height(voice_, ui::px(36));
    lv_obj_set_height(season_, ui::px(36));
    lv_obj_set_height(episode_, ui::px(36));
    lv_obj_set_height(quality_, ui::px(36));
    lv_obj_set_height(device_, ui::px(36));
    lv_obj_set_height(action_, ui::px(40));

    plugin_->open_card_ = this;
    page_ = Page::SEARCH;
    note_text_ = plugin_->text("keyboard_hint");
    render();
    ask_devices();
  }

  void on_theme() override {
    ui::set_color(header_, theme::INK);
    ui::set_color(note_, theme::MUTED);
    ui::set_color(query_label_, theme::INK);
    ui::set_color(keyboard_, theme::MUTED);
    ui::set_color(voice_, theme::INK);
    ui::set_color(season_, theme::INK);
    ui::set_color(episode_, theme::INK);
    ui::set_color(quality_, theme::INK);
    ui::set_color(device_, theme::INK);
    ui::set_color(action_, theme::MUTED);
    for (auto *row : result_rows_) ui::set_color(row, theme::INK);
  }

  void on_tap() override {
    const tessera::Point point = tessera::tap_point();
    ESP_LOGI(TAG, "Card tap received: page=%u x=%d y=%d width=%d height=%d",
             static_cast<unsigned>(page_), point.x, point.y, width_, height_);
    if (point.x < 0 || point.y < 0) return;

    if (page_ == Page::SEARCH) {
      handle_keyboard(point.x, point.y);
      render();
      return;
    }
    if (page_ == Page::RESULTS) {
      const int row = (point.y - ui::px(58)) / std::max(1, result_step_);
      if (row >= 0 && row < static_cast<int>(results_.size())) choose_result(row);
      return;
    }
    if (page_ == Page::PLAYBACK) {
      if (point.y < ui::px(94)) send_transport("pause");
      else if (point.y < ui::px(136)) send_transport("resume");
      else if (point.y < ui::px(178)) send_transport("stop");
      else {
        query_.clear();
        results_.clear();
        page_ = Page::SEARCH;
        note_text_ = plugin_->text("search_prompt");
        render();
      }
      return;
    }
    if (page_ == Page::OPTIONS) {
      if (point.y < ui::px(42)) {
        page_ = Page::SEARCH;
        note_text_ = plugin_->text("search_prompt");
        render();
      } else if (point.y < ui::px(94)) {
        if (!translations_.empty()) {
          translation_index_ = (translation_index_ + 1) % translations_.size();
          season_index_ = episode_index_ = quality_index_ = 0;
        }
        render();
      } else if (series_mode_ && point.y < ui::px(136)) {
        const auto *seasons = selected_seasons();
        if (seasons && !seasons->empty()) {
          season_index_ = (season_index_ + 1) % seasons->size();
          episode_index_ = quality_index_ = 0;
        }
        render();
      } else if (series_mode_ && point.y < ui::px(178)) {
        const auto *episodes = selected_episodes();
        if (episodes && !episodes->empty()) {
          episode_index_ = (episode_index_ + 1) % episodes->size();
          quality_index_ = 0;
        }
        render();
      } else if ((!series_mode_ && point.y < ui::px(136)) ||
                 (series_mode_ && point.y < ui::px(220))) {
        const auto *qualities = selected_qualities();
        if (qualities && !qualities->empty()) quality_index_ = (quality_index_ + 1) % qualities->size();
        render();
      } else if ((!series_mode_ && point.y < ui::px(178)) ||
                 (series_mode_ && point.y < ui::px(262))) {
        if (devices_.empty()) {
          ask_devices();
          note_text_ = plugin_->text("discovering");
        } else {
          device_index_ = (device_index_ + 1) % devices_.size();
        }
        render();
      } else {
        ESP_LOGI(TAG, "Play button tapped");
        play();
      }
    }
  }

  bool on_back() override {
    if (page_ == Page::OPTIONS || page_ == Page::RESULTS || page_ == Page::PLAYBACK) {
      page_ = Page::SEARCH;
      note_text_ = plugin_->text("search_prompt");
      render();
      return true;
    }
    return false;
  }

  void answer(JsonObjectConst message) {
    const uint32_t reply = message["re"] | 0u;
    ESP_LOGD(TAG, "HA response received: request_id=%u ok=%s keys=%u pending(search=%u movie=%u series=%u devices=%u play=%u transport=%u)",
             static_cast<unsigned>(reply), (message["ok"] | false) ? "true" : "false",
             static_cast<unsigned>(message.size()), static_cast<unsigned>(search_asked_),
             static_cast<unsigned>(movie_asked_), static_cast<unsigned>(series_asked_),
             static_cast<unsigned>(devices_asked_), static_cast<unsigned>(play_asked_),
             static_cast<unsigned>(transport_asked_));
    if (devices_asked_ && reply == devices_asked_) {
      devices_asked_ = 0;
      devices_.clear();
      const bool discovery_ok = message["ok"] | false;
      if (discovery_ok) {
        for (JsonObjectConst item : message["result"]["devices"].as<JsonArrayConst>()) {
          Device device;
          device.id = item["id"] | "";
          device.name = item["name"] | "DLNA renderer";
          if (!device.id.empty()) devices_.push_back(device);
        }
      }
      ESP_LOGI(TAG, "DLNA discovery response: request_id=%u ok=%s renderer_count=%u",
               static_cast<unsigned>(reply), discovery_ok ? "true" : "false",
               static_cast<unsigned>(devices_.size()));
      if (play_when_devices_ready_) {
        play_when_devices_ready_ = false;
        if (!devices_.empty()) {
          device_index_ = std::min(device_index_, devices_.size() - 1);
          ESP_LOGI(TAG, "DLNA discovery completed; continuing pending playback with %u device(s)",
                   static_cast<unsigned>(devices_.size()));
          play();
        } else {
          ESP_LOGW(TAG, "Pending playback cancelled: DLNA discovery returned no devices");
          note_text_ = plugin_->text("no_devices");
          render();
        }
      } else {
        if (devices_.empty()) note_text_ = plugin_->text("no_devices");
        render();
      }
      return;
    }

    if (reply == search_asked_) {
      search_asked_ = 0;
      results_.clear();
      if (message["ok"] | false) {
        JsonObjectConst result_data = message["result"].as<JsonObjectConst>();
        for (int i = 0; i < MAX_RESULTS; ++i) {
          const std::string title_key = "title" + std::to_string(i);
          const std::string url_key = "url" + std::to_string(i);
          Result result;
          result.title = result_data[title_key] | "";
          result.url = result_data[url_key] | "";
          ESP_LOGI(TAG, "Search result %d URL length=%u value=%s",
                   i, static_cast<unsigned>(result.url.size()), result.url.c_str());
          if (!result.title.empty() && !result.url.empty()) results_.push_back(result);
        }
        page_ = Page::RESULTS;
        note_text_ = results_.empty() ? plugin_->text("no_results") : plugin_->text("choose_result");
      } else {
        page_ = Page::SEARCH;
        note_text_ = plugin_->text("error");
      }
      render();
      return;
    }

    if (reply == movie_asked_) {
      ESP_LOGI(TAG, "Movie options response matched: request_id=%u ok=%s",
               static_cast<unsigned>(reply), (message["ok"] | false) ? "true" : "false");
      movie_asked_ = 0;
      if (message["ok"] | false) {
        parse_movie(message["result"].as<JsonObjectConst>());
        ESP_LOGI(TAG, "Movie options parsed on device: translations=%u selected_url_length=%u",
                 static_cast<unsigned>(translations_.size()),
                 static_cast<unsigned>(selected_url_.size()));
        if (translations_.empty() && selected_content_type_ == ContentType::UNKNOWN) {
          // Only unknown URL formats use the legacy fallback to series lookup.
          series_asked_ = ask("series", selected_url_);
          note_text_ = plugin_->text("loading");
        } else if (translations_.empty()) {
          page_ = Page::SEARCH;
          note_text_ = plugin_->text("error");
        } else {
          page_ = Page::OPTIONS;
          note_text_ = plugin_->text("choose_option");
        }
      } else {
        note_text_ = plugin_->text("error");
      }
      render();
      return;
    }

    if (reply == series_asked_) {
      series_asked_ = 0;
      // A series response contains translations, seasons, episodes and per-episode qualities.
      if (message["ok"] | false) {
        parse_series(message["result"].as<JsonObjectConst>());
        if (!translations_.empty()) {
          page_ = Page::OPTIONS;
          note_text_ = plugin_->text("choose_option");
        } else {
          page_ = Page::SEARCH;
          note_text_ = plugin_->text("series_not_ready");
        }
      } else {
        page_ = Page::SEARCH;
        note_text_ = plugin_->text("error");
      }
      render();
      return;
    }

    if (reply == play_asked_) {
      ESP_LOGI(TAG, "Play response received: request_id=%u ok=%s",
               static_cast<unsigned>(reply), (message["ok"] | false) ? "true" : "false");
      if (!(message["ok"] | false)) {
        const char *error = message["error"] | "";
        if (!error[0]) error = message["message"] | "no error details";
        ESP_LOGW(TAG, "Play command failed: request_id=%u error=%s",
                 static_cast<unsigned>(reply), error);
      }
      play_asked_ = 0;
      if (message["ok"] | false) {
        const std::string state = message["result"]["state"] | "";
        note_text_ = state == "PLAYING" ? plugin_->text("play_ok") : plugin_->text("playing");
        page_ = Page::PLAYBACK;
      } else {
        note_text_ = plugin_->text("play_failed");
      }
      render();
      return;
    }

    if (reply == transport_asked_) {
      transport_asked_ = 0;
      if (message["ok"] | false) {
        if (transport_command_ == "pause") note_text_ = plugin_->text("paused");
        else if (transport_command_ == "resume") note_text_ = plugin_->text("resumed");
        else {
          note_text_ = plugin_->text("stopped");
          page_ = Page::SEARCH;
        }
      } else {
        note_text_ = plugin_->text("play_failed");
      }
      render();
    }
  }

 private:
  static constexpr int MAX_RESULTS = 6;
  enum class Page : uint8_t { SEARCH, RESULTS, OPTIONS, PLAYBACK };

  enum class ContentType : uint8_t { UNKNOWN, MOVIE, SERIES };

  static ContentType content_type_from_url(const std::string &url) {
    if (url.find("/film/") != std::string::npos || url.find("/mult/") != std::string::npos)
      return ContentType::MOVIE;
    if (url.find("/seria/") != std::string::npos || url.find("/multser/") != std::string::npos)
      return ContentType::SERIES;
    return ContentType::UNKNOWN;
  }

  struct Result {
    std::string title;
    std::string url;
  };
  struct Device {
    std::string id;
    std::string name;
  };
  struct Episode {
    int number = 0;
    std::vector<int> qualities;
  };
  struct Season {
    int number = 0;
    std::vector<Episode> episodes;
  };
  struct Translation {
    std::string name;
    std::vector<int> qualities;
    std::vector<std::string> playback_urls;
    std::vector<std::string> mime_types;
    std::vector<Season> seasons;
  };

  void style_surface(lv_obj_t *obj, lv_color_t background, lv_color_t border, int radius) {
    lv_obj_set_style_bg_color(obj, background, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(obj, 255, LV_PART_MAIN);
    lv_obj_set_style_border_color(obj, border, LV_PART_MAIN);
    lv_obj_set_style_border_width(obj, ui::px(1), LV_PART_MAIN);
    lv_obj_set_style_radius(obj, radius, LV_PART_MAIN);
    lv_obj_set_style_pad_left(obj, ui::px(9), LV_PART_MAIN);
    lv_obj_set_style_pad_right(obj, ui::px(7), LV_PART_MAIN);
    lv_obj_set_style_pad_top(obj, ui::px(4), LV_PART_MAIN);
    lv_obj_set_style_pad_bottom(obj, ui::px(3), LV_PART_MAIN);
  }

  lv_obj_t *make_label(Font font, int x, int y) {
    lv_obj_t *label = ui::label(parent_, font, theme::INK);
    lv_obj_set_width(label, width_);
    lv_obj_set_pos(label, x, y);
    return label;
  }

  uint32_t ask(const char *command, const std::string &url = "") {
    JsonDocument request;
    request["ask"] = "call_service:filmix_dlna.command";
    request["data"]["command"] = command;
    if (!url.empty()) request["data"]["url"] = url;
    ESP_LOGI(TAG, "Sending command=%s URL length=%u value=%s", command,
             static_cast<unsigned>(url.size()), url.c_str());
    const uint32_t request_id = tessera::send(plugin_, request.as<JsonObjectConst>());
    ESP_LOGI(TAG, "HA command queued: command=%s request_id=%u", command,
             static_cast<unsigned>(request_id));
    return request_id;
  }

  void ask_devices() {
    if (devices_asked_) {
      ESP_LOGI(TAG, "DLNA discovery already pending: request_id=%u",
               static_cast<unsigned>(devices_asked_));
      return;
    }
    devices_asked_ = ask("devices");
    ESP_LOGI(TAG, "DLNA discovery request submitted: request_id=%u",
             static_cast<unsigned>(devices_asked_));
    if (!devices_asked_) note_text_ = plugin_->text("error");
  }

  void search() {
    size_t characters = 0;
    for (unsigned char ch : query_) if ((ch & 0xC0) != 0x80) ++characters;
    if (characters < 2) {
      note_text_ = plugin_->text("empty_query");
      return;
    }
    search_asked_ = 0;
    JsonDocument request;
    request["ask"] = "call_service:filmix_dlna.search";
    request["data"]["query"] = query_;
    search_asked_ = tessera::send(plugin_, request.as<JsonObjectConst>());
    note_text_ = search_asked_ ? plugin_->text("searching") : plugin_->text("error");
  }

  void handle_keyboard(int x, int y) {
    const int keyboard_top = ui::px(88);
    if (y < keyboard_top || keyboard_row_height_ <= 0) return;
    const int row = (y - keyboard_top) / keyboard_row_height_;
    if (row == 0) {
      if (russian_keyboard_) {
        static const char *keys[] = {"й","ц","у","к","е","н","г","ш","щ","з","х","ъ"};
        const int col = std::min(11, x * 12 / std::max(1, width_));
        query_ += keys[col];
      } else {
        static const char *keys = "qwertyuiop";
        const int col = std::min(9, x * 10 / std::max(1, width_));
        query_.push_back(keys[col]);
      }
    } else if (row == 1) {
      if (russian_keyboard_) {
        static const char *keys[] = {"ф","ы","в","а","п","р","о","л","д","ж","э"};
        const int col = std::min(10, x * 11 / std::max(1, width_));
        query_ += keys[col];
      } else {
        static const char *keys = "asdfghjkl";
        const int col = std::min(8, x * 9 / std::max(1, width_));
        query_.push_back(keys[col]);
      }
    } else if (row == 2) {
      if (russian_keyboard_) {
        static const char *keys[] = {"я","ч","с","м","и","т","ь","б","ю","ё"};
        const int col = std::min(9, x * 10 / std::max(1, width_));
        query_ += keys[col];
      } else {
        static const char *keys = "zxcvbnm";
        const int col = std::min(6, x * 7 / std::max(1, width_));
        query_.push_back(keys[col]);
      }
    } else if (row == 3) {
      if (x < width_ / 4) {
        if (!query_.empty()) {
          size_t pos = query_.size() - 1;
          while (pos > 0 && (static_cast<unsigned char>(query_[pos]) & 0xC0) == 0x80) --pos;
          query_.erase(pos);
        }
      } else if (x < width_ / 2) {
        query_.push_back(' ');
      } else if (x < (width_ * 3) / 4) {
        russian_keyboard_ = !russian_keyboard_;
      } else {
        search();
      }
    }
  }

  void choose_result(int index) {
    if (index < 0 || index >= static_cast<int>(results_.size())) return;
    selected_url_ = results_[index].url;
    selected_title_ = results_[index].title;
    selected_content_type_ = content_type_from_url(selected_url_);
    ESP_LOGI(TAG, "Selected Filmix URL length=%u value=%s",
             static_cast<unsigned>(selected_url_.size()), selected_url_.c_str());
    translations_.clear();
    if (selected_content_type_ == ContentType::SERIES) {
      series_asked_ = ask("series", selected_url_);
    } else {
      movie_asked_ = ask("movie", selected_url_);
    }
    note_text_ = plugin_->text("loading");
    page_ = Page::OPTIONS;
    render();
  }

  void parse_movie(JsonObjectConst result) {
    selected_title_ = result["title"] | selected_title_;
    series_mode_ = false;
    translations_.clear();
    for (JsonObjectConst item : result["options"].as<JsonArrayConst>()) {
      Translation translation;
      translation.name = item["translation"] | "";
      for (JsonObjectConst stream : item["streams"].as<JsonArrayConst>()) {
        const int value = stream["quality"] | 0;
        const std::string playback_url = stream["playbackUrl"] | "";
        if (value > 0 && !playback_url.empty()) {
          translation.qualities.push_back(value);
          translation.playback_urls.push_back(playback_url);
          translation.mime_types.push_back(stream["mimeType"] | "video/mp4");
        }
      }
      // Backward compatibility with older add-on responses that only contain quality numbers.
      if (translation.qualities.empty()) {
        for (JsonVariantConst quality : item["qualities"].as<JsonArrayConst>()) {
          const int value = quality | 0;
          if (value > 0) translation.qualities.push_back(value);
        }
      }
      if (!translation.name.empty() && !translation.qualities.empty()) translations_.push_back(translation);
    }
    translation_index_ = season_index_ = episode_index_ = quality_index_ = 0;
  }

  void parse_series(JsonObjectConst result) {
    selected_title_ = result["title"] | selected_title_;
    series_mode_ = true;
    translations_.clear();
    for (JsonObjectConst item : result["options"].as<JsonArrayConst>()) {
      Translation translation;
      translation.name = item["translation"] | "";
      for (JsonObjectConst season_item : item["seasons"].as<JsonArrayConst>()) {
        Season season;
        season.number = season_item["season"] | 0;
        for (JsonObjectConst episode_item : season_item["episodes"].as<JsonArrayConst>()) {
          Episode episode;
          episode.number = episode_item["episode"] | 0;
          for (JsonVariantConst quality : episode_item["qualities"].as<JsonArrayConst>()) {
            const int value = quality | 0;
            if (value > 0) episode.qualities.push_back(value);
          }
          if (episode.number > 0 && !episode.qualities.empty()) season.episodes.push_back(episode);
        }
        if (season.number > 0 && !season.episodes.empty()) translation.seasons.push_back(season);
      }
      if (!translation.name.empty() && !translation.seasons.empty()) translations_.push_back(translation);
    }
    translation_index_ = season_index_ = episode_index_ = quality_index_ = 0;
  }

  const std::vector<Season> *selected_seasons() const {
    if (translation_index_ >= translations_.size()) return nullptr;
    return &translations_[translation_index_].seasons;
  }

  const std::vector<Episode> *selected_episodes() const {
    const auto *seasons = selected_seasons();
    if (!seasons || season_index_ >= seasons->size()) return nullptr;
    return &(*seasons)[season_index_].episodes;
  }

  const Season *selected_season() const {
    const auto *seasons = selected_seasons();
    if (!seasons || season_index_ >= seasons->size()) return nullptr;
    return &(*seasons)[season_index_];
  }

  const Episode *selected_episode() const {
    const auto *episodes = selected_episodes();
    if (!episodes || episode_index_ >= episodes->size()) return nullptr;
    return &(*episodes)[episode_index_];
  }

  const std::vector<int> *selected_qualities() const {
    if (series_mode_) {
      const auto *episode = selected_episode();
      return episode ? &episode->qualities : nullptr;
    }
    if (translation_index_ >= translations_.size()) return nullptr;
    return &translations_[translation_index_].qualities;
  }

  void send_transport(const char *command) {
    if (devices_.empty() || device_index_ >= devices_.size()) {
      note_text_ = plugin_->text("no_devices");
      render();
      return;
    }
    JsonDocument request;
    request["ask"] = "call_service:filmix_dlna.command";
    request["data"]["command"] = command;
    request["data"]["device_id"] = devices_[device_index_].id;
    transport_command_ = command;
    transport_asked_ = tessera::send(plugin_, request.as<JsonObjectConst>());
    note_text_ = transport_asked_ ? plugin_->text("playing") : plugin_->text("error");
    render();
  }

  void play() {
    ESP_LOGI(TAG, "Play handler entered: page=%u translations=%u translation_index=%u quality_index=%u devices=%u device_index=%u series=%s",
             static_cast<unsigned>(page_), static_cast<unsigned>(translations_.size()),
             static_cast<unsigned>(translation_index_), static_cast<unsigned>(quality_index_),
             static_cast<unsigned>(devices_.size()), static_cast<unsigned>(device_index_),
             series_mode_ ? "true" : "false");
    const auto *qualities = selected_qualities();
    if (translations_.empty() || !qualities || qualities->empty()) {
      ESP_LOGW(TAG, "Play aborted: translations=%u qualities=%u",
               static_cast<unsigned>(translations_.size()),
               static_cast<unsigned>(qualities ? qualities->size() : 0));
      note_text_ = plugin_->text("error");
      render();
      return;
    }
    if (devices_.empty()) {
      ESP_LOGI(TAG, "No cached DLNA devices; starting discovery before playback");
      play_when_devices_ready_ = true;
      ask_devices();
      if (devices_asked_) {
        note_text_ = plugin_->text("discovering");
      } else {
        play_when_devices_ready_ = false;
        note_text_ = plugin_->text("error");
      }
      render();
      return;
    }
    if (device_index_ >= devices_.size()) device_index_ = 0;
    const auto &translation = translations_[translation_index_];
    const int quality = (*qualities)[std::min(quality_index_, qualities->size() - 1)];
    JsonDocument request;
    request["ask"] = "call_service:filmix_dlna.command";
    request["data"]["command"] = series_mode_ ? "play_episode" : "play_movie";
    // A cached movie playback_url is already resolved by the add-on; sending the page URL too
    // wastes payload space and can push the Tessera request over its 512-byte limit.
    if (series_mode_) request["data"]["url"] = selected_url_;
    request["data"]["quality"] = quality;
    request["data"]["translation"] = translation.name;
    request["data"]["device_id"] = devices_[device_index_].id;
    request["data"]["title"] = selected_title_;
    if (!series_mode_ && quality_index_ < translation.playback_urls.size()) {
      request["data"]["playback_url"] = translation.playback_urls[quality_index_];
      if (quality_index_ < translation.mime_types.size())
        request["data"]["playback_mime_type"] = translation.mime_types[quality_index_];
    }
    if (series_mode_) {
      const auto *season = selected_season();
      const auto *episode = selected_episode();
      if (!season || !episode) {
        note_text_ = plugin_->text("error");
        render();
        return;
      }
      request["data"]["season"] = season->number;
      request["data"]["episode"] = episode->number;
    }
    ESP_LOGI(TAG, "Sending playback request: command=%s quality=%d translation=%s device=%s device_id=%s page_url_length=%u cached_stream=%s stream_url_length=%u",
             series_mode_ ? "play_episode" : "play_movie", quality, translation.name.c_str(),
             devices_[device_index_].name.c_str(), devices_[device_index_].id.c_str(),
             static_cast<unsigned>(selected_url_.size()),
             (!series_mode_ && quality_index_ < translation.playback_urls.size()) ? "true" : "false",
             (!series_mode_ && quality_index_ < translation.playback_urls.size())
               ? static_cast<unsigned>(translation.playback_urls[quality_index_].size()) : 0u);
    play_asked_ = tessera::send(plugin_, request.as<JsonObjectConst>());
    ESP_LOGI(TAG, "Playback request send result: request_id=%u",
             static_cast<unsigned>(play_asked_));
    note_text_ = play_asked_ ? plugin_->text("playing") : plugin_->text("send_failed");
    render();
  }

  void render() {
    std::string heading;
    if (page_ == Page::SEARCH) heading = plugin_->text("search_prompt");
    else if (page_ == Page::RESULTS) heading = plugin_->text("choose_result");
    else if (page_ == Page::PLAYBACK) heading = plugin_->text("playback_title");
    else heading = selected_title_;
    ui::set_text(header_, heading);
    ui::set_text(note_, note_text_);
    for (auto *row : result_rows_) lv_obj_add_flag(row, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(query_label_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(keyboard_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(voice_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(season_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(episode_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(quality_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(device_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(action_, LV_OBJ_FLAG_HIDDEN);

    if (page_ == Page::SEARCH) {
      lv_obj_clear_flag(query_label_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(keyboard_, LV_OBJ_FLAG_HIDDEN);
      ui::set_text(query_label_, query_.empty() ? "_" : query_);
      ui::set_text(keyboard_, russian_keyboard_
        ? "Й Ц У К Е Н Г Ш Щ З Х Ъ\n Ф Ы В А П Р О Л Д Ж Э\n  Я Ч С М И Т Ь Б Ю Ё\nDEL     SPACE     EN     SEARCH"
        : "Q W E R T Y U I O P\n A S D F G H J K L\n  Z X C V B N M\nDEL     SPACE     RU     SEARCH");
    } else if (page_ == Page::RESULTS) {
      for (int i = 0; i < static_cast<int>(results_.size()) && i < MAX_RESULTS; ++i) {
        lv_obj_clear_flag(result_rows_[i], LV_OBJ_FLAG_HIDDEN);
        ui::set_text(result_rows_[i], std::to_string(i + 1) + ". " + results_[i].title);
      }
    } else if (page_ == Page::OPTIONS) {
      lv_obj_clear_flag(voice_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(quality_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(device_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(action_, LV_OBJ_FLAG_HIDDEN);
      const std::string voice = translations_.empty() ? plugin_->text("loading") :
        translations_[translation_index_].name;
      const auto *qualities = selected_qualities();
      const std::string quality = qualities && !qualities->empty()
        ? std::to_string((*qualities)[std::min(quality_index_, qualities->size() - 1)]) + "p" : "-";
      const std::string device = devices_.empty() ? plugin_->text("no_devices") :
        devices_[device_index_].name;
      ui::set_text(voice_, std::string(plugin_->text("choose_translation")) + ": " + voice + "  ›");
      ui::set_text(quality_, std::string(plugin_->text("choose_quality")) + ": " + quality + "  ›");
      ui::set_text(device_, std::string(plugin_->text("choose_device")) + ": " + device + "  ›");
      if (series_mode_) {
        lv_obj_clear_flag(season_, LV_OBJ_FLAG_HIDDEN);
        lv_obj_clear_flag(episode_, LV_OBJ_FLAG_HIDDEN);
        const auto *season = selected_season();
        const auto *episode = selected_episode();
        ui::set_text(season_, std::string(plugin_->text("choose_season")) + ": " +
          (season ? std::to_string(season->number) : "-") + "  ›");
        ui::set_text(episode_, std::string(plugin_->text("choose_episode")) + ": " +
          (episode ? std::to_string(episode->number) : "-") + "  ›");
        lv_obj_set_pos(season_, 0, ui::px(100));
        lv_obj_set_pos(episode_, 0, ui::px(142));
        lv_obj_set_pos(quality_, 0, ui::px(184));
        lv_obj_set_pos(device_, 0, ui::px(226));
        lv_obj_set_pos(action_, 0, ui::px(268));
      } else {
        lv_obj_set_pos(quality_, 0, ui::px(100));
        lv_obj_set_pos(device_, 0, ui::px(142));
        lv_obj_set_pos(action_, 0, ui::px(190));
      }
      ui::set_text(action_, plugin_->text("play"));
    } else {
      lv_obj_clear_flag(voice_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(quality_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(device_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_clear_flag(action_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_set_pos(voice_, 0, ui::px(58));
      lv_obj_set_pos(quality_, 0, ui::px(100));
      lv_obj_set_pos(device_, 0, ui::px(142));
      lv_obj_set_pos(action_, 0, ui::px(190));
      ui::set_text(voice_, plugin_->text("pause"));
      ui::set_text(quality_, plugin_->text("resume"));
      ui::set_text(device_, plugin_->text("stop"));
      ui::set_text(action_, plugin_->text("search_again"));
    }
  }

  Filmix *plugin_;
  lv_obj_t *parent_{}, *header_{}, *note_{}, *query_label_{}, *keyboard_{}, *voice_{}, *season_{}, *episode_{}, *quality_{}, *device_{}, *action_{};
  lv_obj_t *result_rows_[MAX_RESULTS]{};
  int width_ = 0, height_ = 0, result_step_ = 38, keyboard_row_height_ = 0;
  Page page_ = Page::SEARCH;
  std::string query_, note_text_, selected_url_, selected_title_;
  ContentType selected_content_type_ = ContentType::UNKNOWN;
  std::vector<Result> results_;
  std::vector<Device> devices_;
  std::vector<Translation> translations_;
  size_t translation_index_ = 0, season_index_ = 0, episode_index_ = 0, quality_index_ = 0, device_index_ = 0;
  bool series_mode_ = false, russian_keyboard_ = true, play_when_devices_ready_ = false;
  std::string transport_command_;
  uint32_t devices_asked_ = 0, search_asked_ = 0, movie_asked_ = 0, series_asked_ = 0, play_asked_ = 0, transport_asked_ = 0;
};

void Filmix::setup() {
  ESP_LOGI(TAG, "Filmix plugin setup: plugin_id=%s", plugin_id());
  add_tile("browse", [this]() { return new FilmixTile(this); });
  add_card("browse", [this]() { return new FilmixCard(this); }, true);
}

void Filmix::on_message(JsonObjectConst message) {
  if (open_card_) open_card_->answer(message);
}

}  // namespace esphome::filmix
